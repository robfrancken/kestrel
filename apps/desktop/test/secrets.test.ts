import { createMainClient, createMemoryPair } from '@suite/rpc';
import { describe, expect, it } from 'vitest';

import { serveMainRpc } from '../src/main/main-rpc';
import { createSecretService, type SafeStorageLike } from '../src/main/secrets';

/** Reversible, obviously-not-plaintext "encryption" so the tests can see the bytes changed. */
function fakeSafeStorage(options: { available?: boolean; backend?: string } = {}): SafeStorageLike {
  const flip = (buffer: Buffer): Buffer => Buffer.from(buffer.map((byte) => byte ^ 0x5a));
  return {
    isEncryptionAvailable: () => options.available ?? true,
    encryptString: (plaintext) => flip(Buffer.from(`enc:${plaintext}`, 'utf8')),
    decryptString: (ciphertext) => {
      const text = flip(ciphertext).toString('utf8');
      if (!text.startsWith('enc:')) throw new Error('Error while decrypting the ciphertext provided');
      return text.slice(4);
    },
    getSelectedStorageBackend: () => options.backend ?? 'gnome_libsecret',
  };
}

describe('createSecretService', () => {
  it('round-trips through base64 ciphertext', () => {
    const secrets = createSecretService(fakeSafeStorage(), 'darwin');
    const { ciphertext } = secrets.encrypt({ plaintext: 'pa55 wörd ✓' });
    expect(ciphertext).toMatch(/^[A-Za-z0-9+/]+=*$/);
    expect(Buffer.from(ciphertext, 'base64').toString('utf8')).not.toContain('pa55');
    expect(secrets.decrypt({ ciphertext })).toEqual({ plaintext: 'pa55 wörd ✓' });
  });

  it('reports the Linux backend and flags basic_text and unknown as weak', () => {
    for (const [backend, weak] of [
      ['gnome_libsecret', false],
      ['kwallet5', false],
      ['basic_text', true],
      ['unknown', true],
    ] as const) {
      expect(createSecretService(fakeSafeStorage({ backend }), 'linux').status()).toEqual({
        available: true,
        backend,
        weak,
      });
    }
  });

  it('names the OS store on macOS and Windows', () => {
    expect(createSecretService(fakeSafeStorage(), 'darwin').status()).toEqual({
      available: true,
      backend: 'keychain',
      weak: false,
    });
    expect(createSecretService(fakeSafeStorage(), 'win32').status()).toEqual({
      available: true,
      backend: 'dpapi',
      weak: false,
    });
  });

  it('fails with SECRET_UNAVAILABLE when storage is unavailable', () => {
    const secrets = createSecretService(fakeSafeStorage({ available: false }), 'linux');
    expect(secrets.status().available).toBe(false);
    expect(() => secrets.encrypt({ plaintext: 'x' })).toThrow(
      expect.objectContaining({ code: 'SECRET_UNAVAILABLE' }),
    );
    expect(() => secrets.decrypt({ ciphertext: 'AAAA' })).toThrow(
      expect.objectContaining({ code: 'SECRET_UNAVAILABLE' }),
    );
  });

  it('fails with SECRET_UNAVAILABLE on ciphertext it cannot decrypt, without echoing it', () => {
    const secrets = createSecretService(fakeSafeStorage(), 'darwin');
    let caught: unknown;
    try {
      secrets.decrypt({ ciphertext: Buffer.from('garbage-secret').toString('base64') });
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({ code: 'SECRET_UNAVAILABLE' });
    expect(JSON.stringify(caught)).not.toContain('garbage');
  });
});

describe('serveMainRpc', () => {
  it('serves main.secrets.* to the core over its parent-port transport', async () => {
    const [coreSide, mainSide] = createMemoryPair();
    const stop = serveMainRpc(
      mainSide,
      createSecretService(fakeSafeStorage({ backend: 'basic_text' }), 'linux'),
      { ledger: () => [] },
    );
    const main = createMainClient(coreSide);
    const { ciphertext } = await main.main.secrets.encrypt({ plaintext: 'hunter2' });
    expect(await main.main.secrets.decrypt({ ciphertext })).toEqual({ plaintext: 'hunter2' });
    expect(await main.main.secrets.status()).toEqual({ available: true, backend: 'basic_text', weak: true });
    main.close();
    stop();
  });

  it('answers SECRET_UNAVAILABLE as an RPC error', async () => {
    const [coreSide, mainSide] = createMemoryPair();
    const stop = serveMainRpc(mainSide, createSecretService(fakeSafeStorage({ available: false }), 'linux'), {
      ledger: () => [],
    });
    const main = createMainClient(coreSide);
    await expect(main.main.secrets.encrypt({ plaintext: 'x' })).rejects.toMatchObject({
      code: 'SECRET_UNAVAILABLE',
    });
    main.close();
    stop();
  });
});
