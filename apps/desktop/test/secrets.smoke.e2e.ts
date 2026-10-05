import { expect, test } from '@playwright/test';

import { freshDataDir, launch, mainHook, removeDataDir } from './launch';

// Acceptance criterion 4: main.secrets.* through the core, over its parent port, with Electron safeStorage.

test('encrypt then decrypt round-trips through the core, and status matches the environment', async () => {
  const dataDir = freshDataDir();
  const app = await launch(dataDir);
  try {
    await app.firstWindow();
    await expect.poll(() => mainHook(app, 'coreState')).toBe('running');
    const result = await mainHook(app, 'secretsRoundTrip', 'correct horse battery staple');
    expect(result.plaintext).toBe('correct horse battery staple');
    expect(result.ciphertext).not.toContain('correct horse');
    expect(Buffer.from(result.ciphertext, 'base64').toString('utf8')).not.toContain('correct horse');

    const expected = await app.evaluate(({ safeStorage }) => ({
      available: safeStorage.isEncryptionAvailable(),
      backend:
        process.platform === 'linux'
          ? safeStorage.getSelectedStorageBackend()
          : process.platform === 'darwin'
            ? 'keychain'
            : 'dpapi',
    }));
    expect(result.status).toEqual({
      ...expected,
      weak: expected.backend === 'basic_text' || expected.backend === 'unknown',
    });
  } finally {
    await app.close();
    removeDataDir(dataDir);
  }
});
