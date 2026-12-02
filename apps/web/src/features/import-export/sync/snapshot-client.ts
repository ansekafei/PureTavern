/**
 * Transport for the encrypted vault: HTTP calls against `/v1/sync/*`.
 *
 * Nothing here knows what a snapshot contains — it moves opaque bytes and reports HTTP failures with
 * codes the UI can explain. Everything about archives lives one level up in `cloud-sync-service.ts`.
 */

import { readSession } from '@/platform/accounts/session-store';

export type SyncErrorCode =
  | 'not-signed-in'
  | 'unauthorized'
  | 'not-configured'
  | 'too-large'
  | 'not-found'
  | 'server-error'
  | 'unreachable';

export class SyncError extends Error {
  readonly code: SyncErrorCode;
  readonly status: number;

  constructor(code: SyncErrorCode, message: string, status = 0) {
    super(message);
    this.name = 'SyncError';
    this.code = code;
    this.status = status;
  }
}

export interface SyncTransport {
  readonly backend: string;
  readonly username: string;
  readIndex(): Promise<Uint8Array | null>;
  writeIndex(bytes: Uint8Array): Promise<void>;
  readObject(id: string): Promise<Uint8Array | null>;
  writeObject(id: string, bytes: Uint8Array): Promise<void>;
  deleteObject(id: string): Promise<void>;
}

/** Resolves the live session, or throws the one error the panel knows how to explain. */
export function requireSession(): { backend: string; token: string; username: string } {
  const session = readSession();
  if (session === null || Date.parse(session.expiresAt) <= Date.now()) {
    throw new SyncError('not-signed-in', '没有可用的登录会话，云端同步需要先登录。');
  }
  return { backend: session.backend, token: session.token, username: session.account.username };
}

export function createSyncTransport(): SyncTransport {
  const { backend, token, username } = requireSession();

  return {
    backend,
    username,
    readIndex: () => request(backend, token, '/v1/sync/index', 'GET').then(readOptionalBody),
    writeIndex: (bytes) => request(backend, token, '/v1/sync/index', 'PUT', bytes).then(noBody),
    readObject: (id) =>
      request(backend, token, `/v1/sync/objects/${encodeURIComponent(id)}`, 'GET').then(
        readOptionalBody,
      ),
    writeObject: (id, bytes) =>
      request(backend, token, `/v1/sync/objects/${encodeURIComponent(id)}`, 'PUT', bytes).then(
        noBody,
      ),
    deleteObject: (id) =>
      request(backend, token, `/v1/sync/objects/${encodeURIComponent(id)}`, 'DELETE').then(noBody),
  };
}

async function request(
  backend: string,
  token: string,
  path: string,
  method: string,
  body?: Uint8Array,
): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(`${backend}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { 'content-type': 'application/octet-stream' }),
      },
      ...(body === undefined ? {} : { body: toBuffer(body) }),
    });
  } catch {
    throw new SyncError('unreachable', '连不上后端，检查网络或后端地址。');
  }

  if (response.ok || response.status === 404) return response;
  throw toError(response.status);
}

async function readOptionalBody(response: Response): Promise<Uint8Array | null> {
  if (response.status === 404) return null;
  return new Uint8Array(await response.arrayBuffer());
}

function noBody(response: Response): void {
  // 204 is success and carries nothing; the caller only needs to know it did not throw.
  void response;
}

function toError(status: number): SyncError {
  if (status === 401) return new SyncError('unauthorized', '会话已经失效，请重新登录。', status);
  if (status === 403) return new SyncError('unauthorized', '这个账号当前不可用。', status);
  if (status === 404) return new SyncError('not-found', '云端没有这份数据。', status);
  if (status === 413) return new SyncError('too-large', '数据包太大，超过了单次上传上限。', status);
  if (status === 500) {
    return new SyncError('not-configured', '后端的同步存储没有配置好。', status);
  }
  return new SyncError('server-error', `后端返回了 ${status}。`, status);
}

function toBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return copy;
}
