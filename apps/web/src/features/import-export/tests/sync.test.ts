import { afterEach, describe, expect, it, vi } from 'vitest';

import { sealSnapshot, openSnapshot } from '../sync/snapshot-crypto';
import { SyncError, createSyncTransport } from '../sync/snapshot-client';

const KEK = new Uint8Array(32).fill(7);
const OTHER_KEK = new Uint8Array(32).fill(9);

describe('snapshot envelope', () => {
  it('round-trips bytes and leaves nothing readable in the envelope', async () => {
    const plaintext = new TextEncoder().encode('{"modules":["settings"]}');
    const sealed = await sealSnapshot(plaintext, KEK);

    expect(String.fromCharCode(...sealed.subarray(0, 4))).toBe('PTV1');
    expect(new TextDecoder().decode(sealed)).not.toContain('settings');

    const opened = await openSnapshot(sealed, KEK);
    expect(new TextDecoder().decode(opened)).toBe('{"modules":["settings"]}');
  });

  it('uses a fresh IV per call, so identical snapshots differ on the wire', async () => {
    const plaintext = new Uint8Array([1, 2, 3]);
    const first = await sealSnapshot(plaintext, KEK);
    const second = await sealSnapshot(plaintext, KEK);
    expect(Buffer.from(first).equals(Buffer.from(second))).toBe(false);
  });

  it('refuses the wrong key', async () => {
    const sealed = await sealSnapshot(new Uint8Array([1, 2, 3]), KEK);
    await expect(openSnapshot(sealed, OTHER_KEK)).rejects.toThrow('snapshot-decrypt-failed');
  });

  it('refuses a payload that is not one of ours', async () => {
    const foreign = new TextEncoder().encode('PK\u0003\u0004 not an envelope at all');
    await expect(openSnapshot(foreign, KEK)).rejects.toThrow('snapshot-not-pure-tavern');
  });

  it('refuses a truncated envelope', async () => {
    await expect(openSnapshot(new Uint8Array([0x50, 0x54]), KEK)).rejects.toThrow(
      'snapshot-too-short',
    );
  });
});

describe('sync transport', () => {
  const now = Date.now();

  function signedIn(): void {
    globalThis.sessionStorage.setItem(
      'pt.auth.session',
      JSON.stringify({
        backend: 'https://backend.test',
        token: 'tok',
        expiresAt: new Date(now + 3_600_000).toISOString(),
        account: { accountId: 'a', username: 'muzi', admin: false, createdAt: '' },
      }),
    );
  }

  afterEach(() => {
    globalThis.sessionStorage.clear();
    vi.unstubAllGlobals();
  });

  it('refuses to act without a session instead of firing an unauthenticated request', () => {
    expect(() => createSyncTransport()).toThrow(SyncError);
  });

  it('treats a missing object as "nothing stored yet", not as an error', async () => {
    signedIn();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 404 })));
    const transport = createSyncTransport();
    await expect(transport.readIndex()).resolves.toBeNull();
  });

  it('sends the bearer token and reports a dead session as unauthorized', async () => {
    signedIn();
    const fetchMock = vi.fn(async () => new Response(null, { status: 401 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(createSyncTransport().readIndex()).rejects.toMatchObject({ code: 'unauthorized' });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://backend.test/v1/sync/index',
      expect.objectContaining({ headers: expect.objectContaining({ authorization: 'Bearer tok' }) }),
    );
  });

  it('reports a dead network as unreachable', async () => {
    signedIn();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      }),
    );
    await expect(createSyncTransport().readIndex()).rejects.toMatchObject({ code: 'unreachable' });
  });
});
