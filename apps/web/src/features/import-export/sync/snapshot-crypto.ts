/**
 * Snapshot envelope.
 *
 * Every byte the backend stores is opaque: `PTV1` magic, a 12-byte IV, then AES-256-GCM ciphertext.
 * The key is the vault key derived from the passphrase on the device, so a stolen session token buys
 * an attacker the ability to overwrite or delete a vault — never to read one.
 *
 * The magic is not decoration: it is what stops a future format change from silently decrypting into
 * garbage, and it makes "this object was written by something else" a hard error instead of a mystery.
 */

import type { ByteView } from '@/platform/accounts/key-material';

const MAGIC = new Uint8Array([0x50, 0x54, 0x56, 0x31]); // "PTV1"
const IV_BYTES = 12;
const AAD = new TextEncoder().encode('pure-tavern-snapshot:v1');

export async function sealSnapshot(plaintext: Uint8Array, kek: Uint8Array): Promise<ByteView> {
  const key = await importKey(kek);
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const sealed = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: AAD },
    key,
    toBuffer(plaintext),
  );

  const out = new Uint8Array(MAGIC.length + IV_BYTES + sealed.byteLength);
  out.set(MAGIC, 0);
  out.set(iv, MAGIC.length);
  out.set(new Uint8Array(sealed), MAGIC.length + IV_BYTES);
  return out;
}

export async function openSnapshot(envelope: Uint8Array, kek: Uint8Array): Promise<ByteView> {
  if (envelope.byteLength <= MAGIC.length + IV_BYTES) throw new Error('snapshot-too-short');
  for (let index = 0; index < MAGIC.length; index += 1) {
    if (envelope[index] !== MAGIC[index]) throw new Error('snapshot-not-pure-tavern');
  }

  const iv = new Uint8Array(envelope.subarray(MAGIC.length, MAGIC.length + IV_BYTES));
  const ciphertext = envelope.subarray(MAGIC.length + IV_BYTES);
  const key = await importKey(kek);

  try {
    const opened = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv, additionalData: AAD },
      key,
      toBuffer(ciphertext),
    );
    return new Uint8Array(opened);
  } catch {
    // GCM failure is indistinguishable between "wrong key" and "tampered bytes"; both mean the same
    // thing to the user, and saying which would leak whether a passphrase guess was close.
    throw new Error('snapshot-decrypt-failed');
  }
}

async function importKey(kek: Uint8Array): Promise<CryptoKey> {
  if (kek.byteLength !== 32) throw new Error('invalid-kek');
  return crypto.subtle.importKey('raw', toBuffer(kek), 'AES-GCM', false, ['encrypt', 'decrypt']);
}

/** Copies into a fresh ArrayBuffer so the compiler stops widening the view to ArrayBufferLike. */
function toBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return copy;
}
