import { describe, expect, it } from 'vitest';

import { PBKDF2_ITERATIONS, VERIFIER_PATTERN, deriveKeyMaterial } from './key-material';

describe('deriveKeyMaterial', () => {
  it('derives a 64-hex verifier and a 32-byte kek', async () => {
    const material = await deriveKeyMaterial('muzi', 'correct horse battery');
    expect(material.verifier).toMatch(VERIFIER_PATTERN);
    expect(material.kek).toHaveLength(32);
    expect(PBKDF2_ITERATIONS).toBe(600_000);
  }, 30_000);

  it('is deterministic for the same inputs so every device can log in', async () => {
    const first = await deriveKeyMaterial('muzi', 'same passphrase');
    const second = await deriveKeyMaterial('muzi', 'same passphrase');
    expect(second.verifier).toBe(first.verifier);
    expect([...second.kek]).toEqual([...first.kek]);
  }, 30_000);

  it('ignores username case and surrounding whitespace, matching the server-side normalisation', async () => {
    const plain = await deriveKeyMaterial('Muzi', 'same passphrase');
    const padded = await deriveKeyMaterial('  muzi  ', 'same passphrase');
    expect(padded.verifier).toBe(plain.verifier);
  }, 30_000);

  it('produces a different verifier when the passphrase differs', async () => {
    const right = await deriveKeyMaterial('muzi', 'passphrase');
    const wrong = await deriveKeyMaterial('muzi', 'passphrase ');
    expect(wrong.verifier).not.toBe(right.verifier);
  }, 30_000);

  it('rejects empty inputs instead of deriving something weak', async () => {
    await expect(deriveKeyMaterial('', 'passphrase')).rejects.toThrow('username-required');
    await expect(deriveKeyMaterial('muzi', '')).rejects.toThrow('passphrase-required');
  });
});
