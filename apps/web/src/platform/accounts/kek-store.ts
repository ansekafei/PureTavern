/**
 * The vault key, kept for the life of the tab.
 *
 * `deriveKeyMaterial` deliberately never persists the KEK, so a page reload after login leaves us
 * with a valid session token but no way to decrypt a snapshot. Re-deriving on demand would mean
 * asking for the passphrase every time the data panel opens, so we cache it in sessionStorage:
 * same lifetime as the session token, same trust level, and it dies when the tab closes.
 */

import { toHex } from './key-material';

const KEK_KEY = 'pt.auth.kek';

export function readKek(): Uint8Array<ArrayBuffer> | null {
  let raw: string | null;
  try {
    raw = globalThis.sessionStorage.getItem(KEK_KEY);
  } catch {
    return null;
  }
  if (raw === null || !/^[a-f0-9]{64}$/u.test(raw)) return null;

  const bytes = new Uint8Array(32);
  for (let index = 0; index < 32; index += 1) {
    bytes[index] = Number.parseInt(raw.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
}

export function writeKek(kek: Uint8Array): void {
  try {
    globalThis.sessionStorage.setItem(KEK_KEY, toHex(kek));
  } catch {
    // Private mode: the caller will just be asked for the passphrase next time.
  }
}

export function clearKek(): void {
  try {
    globalThis.sessionStorage.removeItem(KEK_KEY);
  } catch {
    // ignore
  }
}
