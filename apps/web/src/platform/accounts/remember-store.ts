/**
 * "Remember me" storage.
 *
 * This is the only place in the app that keeps a passphrase at rest. That is intentional and was
 * chosen by the owner: the passphrase is the vault key, so without it an automatic refill cannot
 * happen, and asking for the address / account / passphrase three times a day is what makes people
 * pick a one-character passphrase. The trade-off is stated in the UI next to the checkbox.
 *
 * Scope: localStorage (survives closing the browser), strictly opt-in, wiped by 忘记我的信息.
 */

const REMEMBER_KEY = 'pt.auth.remember';

export interface RememberedCredentials {
  backend: string;
  username: string;
  passphrase: string;
}

export function readRemembered(): RememberedCredentials | null {
  let raw: string | null;
  try {
    raw = globalThis.localStorage.getItem(REMEMBER_KEY);
  } catch {
    return null;
  }
  if (raw === null) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== 'object') return null;

  const record = parsed as Record<string, unknown>;
  const backend = record['backend'];
  const username = record['username'];
  const passphrase = record['passphrase'];
  if (typeof backend !== 'string' || typeof username !== 'string' || typeof passphrase !== 'string') {
    return null;
  }
  return { backend, username, passphrase };
}

export function writeRemembered(credentials: RememberedCredentials): void {
  try {
    globalThis.localStorage.setItem(REMEMBER_KEY, JSON.stringify(credentials));
  } catch {
    // Quota or private mode: remembering is a convenience, never a requirement.
  }
}

export function clearRemembered(): void {
  try {
    globalThis.localStorage.removeItem(REMEMBER_KEY);
  } catch {
    // ignore
  }
}

export function hasRemembered(): boolean {
  return readRemembered() !== null;
}
