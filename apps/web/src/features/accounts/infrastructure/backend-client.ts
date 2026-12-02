/**
 * Minimal typed client for the remote backend (`pure-tavern-generation-proxy`).
 *
 * Only the account endpoints live here. The vault endpoints are deliberately out of scope: they
 * carry the encrypted payload and belong to the sync feature, not to the login page.
 */

export interface AccountSummary {
  accountId: string;
  username: string;
  admin: boolean;
  createdAt: string;
}

export interface AuthSession {
  token: string;
  expiresAt: string;
  account: AccountSummary;
}

export type BackendErrorCode =
  | 'invalid-url'
  | 'unreachable'
  | 'timeout'
  | 'not-pure-tavern'
  | 'bad-response'
  | 'invalid-credentials'
  | 'invite-required'
  | 'invite-invalid'
  | 'username-taken'
  | 'account-disabled'
  | 'too-many-accounts'
  | 'invalid-request'
  | 'server-error'
  | 'unknown';

export class BackendError extends Error {
  readonly code: BackendErrorCode;
  readonly status: number | undefined;

  constructor(code: BackendErrorCode, message: string, status?: number) {
    super(message);
    this.name = 'BackendError';
    this.code = code;
    this.status = status;
  }
}

const REQUEST_TIMEOUT_MS = 12_000;
const PROBE_TIMEOUT_MS = 8_000;
const EXPECTED_PROTOCOL = 'pure-tavern-generation-proxy';

/**
 * Accepts what a human would paste ("pt-b.example.com", trailing slash, uppercase host) and returns
 * a canonical origin. Extra path segments are preserved so a reverse-proxied deployment under
 * `/tavern/` keeps working.
 */
export function normalizeBackendUrl(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) throw new BackendError('invalid-url', 'empty');

  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//iu.test(trimmed) ? trimmed : `https://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    throw new BackendError('invalid-url', trimmed);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new BackendError('invalid-url', trimmed);
  }
  const path = parsed.pathname.replace(/\/+$/u, '');
  return `${parsed.origin}${path}`;
}

export async function probeBackend(baseUrl: string): Promise<void> {
  const body = await request('GET', `${baseUrl}/v1/health`, undefined, undefined, PROBE_TIMEOUT_MS);
  if (body === null || typeof body !== 'object') throw new BackendError('not-pure-tavern', 'non-object');
  const record = body as Record<string, unknown>;
  if (record['protocol'] !== EXPECTED_PROTOCOL) throw new BackendError('not-pure-tavern', 'protocol');
  if (record['auth'] !== 'session') throw new BackendError('not-pure-tavern', 'legacy-backend');
}

export async function register(
  baseUrl: string,
  username: string,
  verifier: string,
  invite: string | null,
): Promise<AuthSession> {
  return callAuth(baseUrl, 'register', { username, verifier, invite });
}

export async function login(
  baseUrl: string,
  username: string,
  verifier: string,
): Promise<AuthSession> {
  return callAuth(baseUrl, 'login', { username, verifier });
}

export async function logout(baseUrl: string, token: string): Promise<void> {
  try {
    await request('POST', `${baseUrl}/v1/auth/logout`, undefined, token);
  } catch {
    // Logging out is best-effort: the local session is cleared regardless.
  }
}

export async function fetchMe(baseUrl: string, token: string): Promise<AccountSummary> {
  const body = await request('GET', `${baseUrl}/v1/auth/me`, undefined, token);
  return readAccount(body);
}

async function callAuth(
  baseUrl: string,
  action: 'register' | 'login',
  payload: Record<string, unknown>,
): Promise<AuthSession> {
  const body = await request('POST', `${baseUrl}/v1/auth/${action}`, payload, undefined);
  const record = assertRecord(body);
  const token = record['token'];
  const expiresAt = record['expiresAt'];
  if (typeof token !== 'string' || typeof expiresAt !== 'string') {
    throw new BackendError('bad-response', 'missing-token');
  }
  return { token, expiresAt, account: readAccount(record['account']) };
}

function readAccount(raw: unknown): AccountSummary {
  const record = assertRecord(raw);
  const accountId = record['accountId'];
  const username = record['username'];
  if (typeof accountId !== 'string' || typeof username !== 'string') {
    throw new BackendError('bad-response', 'missing-account');
  }
  return {
    accountId,
    username,
    admin: record['admin'] === true,
    createdAt: typeof record['createdAt'] === 'string' ? record['createdAt'] : '',
  };
}

function assertRecord(raw: unknown): Record<string, unknown> {
  if (raw === null || typeof raw !== 'object') throw new BackendError('bad-response', 'not-object');
  return raw as Record<string, unknown>;
}

async function request(
  method: 'GET' | 'POST',
  url: string,
  payload: Record<string, unknown> | undefined,
  token: string | undefined,
  timeoutMs: number = REQUEST_TIMEOUT_MS,
): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const headers: Record<string, string> = { accept: 'application/json' };
  if (payload !== undefined) headers['content-type'] = 'application/json';
  if (token !== undefined) headers['authorization'] = `Bearer ${token}`;

  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers,
      signal: controller.signal,
      ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
    });
  } catch (error) {
    throw controller.signal.aborted
      ? new BackendError('timeout', url)
      : new BackendError('unreachable', error instanceof Error ? error.message : url);
  } finally {
    clearTimeout(timer);
  }

  const text = await response.text();
  let body: unknown = null;
  if (text.length > 0) {
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
  }

  if (!response.ok) throw errorFromResponse(response.status, body);
  return body;
}

function errorFromResponse(status: number, body: unknown): BackendError {
  let code: unknown;
  let message = '';
  if (body !== null && typeof body === 'object') {
    const record = body as Record<string, unknown>;
    const detail = record['detail'];
    const nested = record['error'];
    if (nested !== null && typeof nested === 'object') {
      const errorRecord = nested as Record<string, unknown>;
      code = errorRecord['code'];
      if (typeof errorRecord['message'] === 'string') message = errorRecord['message'];
    } else if (typeof detail === 'string') {
      code = detail;
    } else if (typeof record['code'] === 'string') {
      code = record['code'];
    }
  }

  const mapped = mapErrorCode(typeof code === 'string' ? code : '');
  if (mapped !== 'unknown') return new BackendError(mapped, message, status);
  if (status >= 500) return new BackendError('server-error', message, status);
  if (status === 422 || status === 400) return new BackendError('invalid-request', message, status);
  return new BackendError('unknown', message || `http-${status}`, status);
}

function mapErrorCode(code: string): BackendErrorCode {
  switch (code) {
    case 'invalid-credentials':
    case 'invite-required':
    case 'invite-invalid':
    case 'invalid-invite':
    case 'username-taken':
    case 'account-disabled':
    case 'too-many-accounts':
    case 'invalid-request':
    case 'unauthorized':
      return code === 'unauthorized' ? 'invalid-credentials' : (code as BackendErrorCode);
    default:
      return 'unknown';
  }
}
