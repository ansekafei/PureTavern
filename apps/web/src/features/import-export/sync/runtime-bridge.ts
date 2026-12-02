/**
 * The panel is plain JS in the legacy runtime, so the cloud vault reaches it through a global.
 *
 * Everything crossing this boundary is JSON-serialisable on purpose: this is the seam between two
 * worlds, and a Blob or a typed array crossing it would be a silent source of "works in Chrome only"
 * bugs. Errors are flattened into `{ok:false, code, message}` so a thrown SyncError does not surface
 * in the panel as an unhandled rejection.
 */

import type { ArchiveConflictStrategy } from '@pure-tavern/contracts';
import type { CloudSnapshot, CloudStatus, CloudSyncService, PullResult, PushResult } from './cloud-sync-service';
import { SyncError } from './snapshot-client';

export interface CloudSyncRuntimeBridge {
  status(): CloudStatus;
  list(): Promise<BridgeResult<CloudSnapshot[]>>;
  push(label?: string): Promise<BridgeResult<PushResult>>;
  pull(id: string, strategy?: ArchiveConflictStrategy): Promise<BridgeResult<PullResult>>;
  remove(id: string): Promise<BridgeResult<null>>;
}

export type BridgeResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: string; message: string };

declare global {
  var __PURE_TAVERN_SYNC__: CloudSyncRuntimeBridge | undefined;
}

export function installCloudSyncRuntimeBridge(sync: CloudSyncService): CloudSyncRuntimeBridge {
  const bridge: CloudSyncRuntimeBridge = {
    status: () => sync.status(),
    list: () => guard(() => sync.list()),
    push: (label) => guard(() => sync.push(label === undefined ? {} : { label })),
    pull: (id, strategy) => guard(() => sync.pull(id, strategy ?? 'merge')),
    remove: (id) => guard(async () => (await sync.remove(id), null)),
  };

  globalThis.__PURE_TAVERN_SYNC__ = bridge;
  return bridge;
}

async function guard<T>(action: () => Promise<T>): Promise<BridgeResult<T>> {
  try {
    return { ok: true, value: await action() };
  } catch (error) {
    if (error instanceof SyncError) return { ok: false, code: error.code, message: error.message };
    return {
      ok: false,
      code: 'unexpected',
      message: error instanceof Error ? error.message : String(error),
    };
  }
}
