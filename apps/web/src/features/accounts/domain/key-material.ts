/**
 * Passphrase key derivation.
 *
 * The passphrase never leaves the device. What goes to the server is a *verifier*: a 64-hex digest
 * that proves "this caller knows the passphrase" without being usable to decrypt anything.
 *
 *   salt     = SHA-256("pure-tavern-sync-salt:v1:" + username)
 *   material = PBKDF2-SHA256(passphrase, salt, 600_000) → 64 bytes
 *   verifier = hex(SHA-256(material[0..32]))
 *   KEK      = material[32..64]        (vault encryption key, stays in memory)
 *
 * The salt is derived from the username rather than fetched from the server, so login needs no
 * pre-flight request and the server cannot answer "does this account exist?" any faster than the
 * login call itself.
 */

export const SALT_PREFIX = 'pure-tavern-sync-salt:v1:';
export const PBKDF2_ITERATIONS = 600_000;
export const VERIFIER_PATTERN = /^[a-f0-9]{64}$/u;

/** Buffers stop being assignable to `BufferSource` once the compiler widens them to `ArrayBufferLike`. */
export type ByteView = Uint8Array<ArrayBuffer>;

export interface KeyMaterial {
  /** 64 lowercase hex characters. Sent to the server at register/login. */
  verifier: string;
  /**
   * 32-byte vault key. Deliberately not persisted anywhere: losing the tab means deriving it again
   * from the passphrase, which is the point.
   */
  kek: ByteView;
}

export async function deriveKeyMaterial(
  username: string,
  passphrase: string,
): Promise<KeyMaterial> {
  const normalised = username.trim().toLowerCase();
  if (normalised.length === 0) throw new Error('username-required');
  if (passphrase.length === 0) throw new Error('passphrase-required');

  const salt = await sha256Bytes(new TextEncoder().encode(`${SALT_PREFIX}${normalised}`));
  const baseKey = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(passphrase),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' },
    baseKey,
    512,
  );

  const material: ByteView = new Uint8Array(bits);
  const verifier = toHex(await sha256Bytes(material.subarray(0, 32)));
  const kek: ByteView = new Uint8Array(material.subarray(32, 64));

  material.fill(0);
  return { verifier, kek };
}

export async function sha256Bytes(input: BufferSource): Promise<ByteView> {
  const digest = await crypto.subtle.digest('SHA-256', input);
  return new Uint8Array(digest);
}

export function toHex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}
