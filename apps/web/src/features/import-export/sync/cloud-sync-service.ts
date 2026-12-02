/**
 * Cloud vault, one archive at a time.
 *
 * The unit of sync is a whole `pure-tavern-archive` ZIP, exactly what the data panel's export button
 * produces and what its recovery points already hold. That is a deliberate simplification: per-file
 * sync would need a merge rule for "both devices edited something", and every wrong merge rule in
 * this domain destroys data quietly. An archive is atomic — it either arrived or it did not.
 *
 * The index (also encrypted) carries the metadata; the object carries the bytes; the plaintext
 * SHA-256 carried in the index is what catches a truncated upload before it is imported.
 */

import type { PureTavernArchiveManifest } from '@pure-tavern/contracts';
import { sha256 } from 'js-sha256';

import { readKek } from '@/platform/accounts/kek-store';
import { readSession } from '@/platform/accounts/session-store';

import type { ArchiveService } from '../application/archive-service';
import type { ArchiveConflictStrategy } from '@pure-tavern/contracts';
import type { SyncTransport } from './snapshot-client';
import { SyncError, createSyncTransport } from './snapshot-client';
import { openSnapshot, sealSnapshot } from './snapshot-crypto';

export interface CloudSnapshot {
  id: string;
  objectId: string;
  label: string;
  createdAt: string;
  size: number;
  sha256: string;
  reason: 'manual' | 'pre-import' | 'pre-restore';
  appVersion: string;
  upstreamVersion: string;
  moduleIds: string[];
  manifest: {
    modules: number;
    records: number;
  };
}

export interface CloudStatus {
  signedIn: boolean;
  backend: string | null;
  username: string | null;
  locked: boolean;
  snapshots: CloudSnapshot[];
}

export interface PushResult {
  snapshot: CloudSnapshot;
  fileName: string;
}

export interface PullResult {
  report: string;
  moduleCount: number;
}

interface SnapshotIndex {
  version: 1;
  snapshots: CloudSnapshot[];
}

const INDEX_VERSION = 1;
const MAX_SNAPSHOTS = 8;

export class CloudSyncService {
  readonly #archive: ArchiveService;
  readonly #clock: () => Date;

  constructor(archive: ArchiveService, options: { clock?: () => Date } = {}) {
    this.#archive = archive;
    this.#clock = options.clock ?? (() => new Date());
  }

  /** Cheap enough to call every time the panel opens: reads the session, not the network. */
  status(): CloudStatus {
    const session = readSession();
    const signedIn = session !== null && Date.parse(session.expiresAt) > Date.now();
    return {
      signedIn,
      backend: signedIn ? session.backend : null,
      username: signedIn ? session.account.username : null,
      locked: signedIn && readKek() === null,
      snapshots: [],
    };
  }

  async list(): Promise<CloudSnapshot[]> {
    return (await this.#readIndex(createSyncTransport())).snapshots;
  }

  async push(options: { label?: string; reason?: CloudSnapshot['reason'] } = {}): Promise<PushResult> {
    const transport = createSyncTransport();
    const kek = requireKek();

    const exported = await this.#archive.exportArchive({ includeSecrets: true });
    const plaintext = new Uint8Array(await exported.blob.arrayBuffer());
    const digest = sha256(plaintext);
    // Content addressing: the same archive uploaded twice reuses one object instead of piling up
    // duplicates on the backend.
    const objectId = digest.slice(0, 40);

    await transport.writeObject(objectId, await sealSnapshot(plaintext, kek));

    const snapshot: CloudSnapshot = {
      id: objectId,
      objectId,
      label: options.label?.trim() || defaultLabel(this.#clock()),
      createdAt: this.#clock().toISOString(),
      size: plaintext.byteLength,
      sha256: digest,
      reason: options.reason ?? 'manual',
      appVersion: exported.manifest.appVersion ?? '',
      upstreamVersion: exported.manifest.upstreamVersion ?? '',
      moduleIds: moduleIdsOf(exported.manifest),
      manifest: {
        modules: exported.manifest.modules?.length ?? 0,
        records: countRecords(exported.manifest),
      },
    };

    const index = await this.#readIndex(transport);
    const snapshots = [snapshot, ...index.snapshots.filter((item) => item.objectId !== objectId)]
      .slice(0, MAX_SNAPSHOTS)
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt));

    await this.#writeIndex(transport, { version: INDEX_VERSION, snapshots }, kek);
    await this.#prune(transport, index.snapshots, snapshots);

    return { snapshot, fileName: exported.fileName };
  }

  async pull(id: string, strategy: ArchiveConflictStrategy = 'merge'): Promise<PullResult> {
    const transport = createSyncTransport();
    const kek = requireKek();

    const snapshot = (await this.#readIndex(transport)).snapshots.find(
      (item) => item.id === id || item.objectId === id,
    );
    if (snapshot === undefined) throw new SyncError('not-found', '云端找不到这份快照。');

    const envelope = await transport.readObject(snapshot.objectId);
    if (envelope === null) throw new SyncError('not-found', '快照的记录还在，但数据对象已经不在了。');

    const plaintext = await openSnapshot(envelope, kek);
    const digest = sha256(plaintext);
    if (digest !== snapshot.sha256) {
      throw new SyncError('server-error', '快照校验不通过（内容与记录不符），已停止导入。');
    }

    const report = await this.#archive.importArchive(new Blob([toBuffer(plaintext)], { type: 'application/zip' }), {
      includeSecrets: true,
      strategy,
      // Non-negotiable: the local state is replaced/merged by remote bytes, so there is always a
      // local recovery point to go back to if the result is not what the user expected.
      createRecoveryPoint: true,
    });

    return { report: summarize(report), moduleCount: report.modules.length };
  }

  async remove(id: string): Promise<void> {
    const transport = createSyncTransport();
    const kek = requireKek();
    const index = await this.#readIndex(transport);
    const snapshot = index.snapshots.find((item) => item.id === id || item.objectId === id);
    if (snapshot === undefined) return;

    const snapshots = index.snapshots.filter((item) => item !== snapshot);
    await this.#writeIndex(transport, { version: INDEX_VERSION, snapshots }, kek);
    // Object last: if this fails the index already forgot it, which is recoverable; the reverse order
    // would leave a dangling entry that the user cannot delete.
    await transport.deleteObject(snapshot.objectId).catch(() => undefined);
  }

  async #readIndex(transport: SyncTransport): Promise<SnapshotIndex> {
    const envelope = await transport.readIndex();
    if (envelope === null) return { version: INDEX_VERSION, snapshots: [] };

    const plaintext = await openSnapshot(envelope, requireKek());
    const parsed: unknown = JSON.parse(new TextDecoder().decode(plaintext));
    if (parsed === null || typeof parsed !== 'object') {
      throw new SyncError('server-error', '云端的索引格式无法识别。');
    }

    const snapshots = (parsed as { snapshots?: unknown }).snapshots;
    return {
      version: INDEX_VERSION,
      snapshots: Array.isArray(snapshots) ? (snapshots as CloudSnapshot[]) : [],
    };
  }

  async #writeIndex(
    transport: SyncTransport,
    index: SnapshotIndex,
    kek: Uint8Array,
  ): Promise<void> {
    const plaintext = new TextEncoder().encode(JSON.stringify(index));
    await transport.writeIndex(await sealSnapshot(plaintext, kek));
  }

  /** Deletes objects dropped by the retention window; a failure here must not fail the push. */
  async #prune(
    transport: SyncTransport,
    before: readonly CloudSnapshot[],
    after: readonly CloudSnapshot[],
  ): Promise<void> {
    const kept = new Set(after.map((item) => item.objectId));
    const dropped = before.filter((item) => !kept.has(item.objectId));
    await Promise.all(
      dropped.map((item) => transport.deleteObject(item.objectId).catch(() => undefined)),
    );
  }
}

function requireKek(): Uint8Array<ArrayBuffer> {
  const kek = readKek();
  if (kek === null) {
    throw new SyncError('not-signed-in', '这条标签页没有解锁的密钥，请重新登录后再试。');
  }
  return kek;
}

function defaultLabel(now: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

function moduleIdsOf(manifest: PureTavernArchiveManifest): string[] {
  return (manifest.modules ?? []).map((module) => module.moduleId);
}

function countRecords(manifest: PureTavernArchiveManifest): number {
  return (manifest.modules ?? []).reduce((total, module) => total + (module.recordCount ?? 0), 0);
}

function summarize(report: { modules: readonly { moduleId: string; imported?: number }[]; warnings: readonly string[] }): string {
  const lines = report.modules.map(
    (module) => `${module.moduleId}：${module.imported ?? 0} 条`,
  );
  const header = `已从云端导入 ${report.modules.length} 个模块`;
  return [header, ...lines, ...report.warnings.map((warning) => `注意：${warning}`)].join('\n');
}

function toBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return copy;
}
