import { CONTRACT_VERSION } from '@suite/contracts';
import { expect } from 'vitest';

import { contract } from './_harness';

// app.* (spec 02 §5.1). Owner: WP 1.7; app.openInEditor (suite principles §5.3): F4 (WP 11.4).

contract('app', ({ test }) => {
  test('reports versions, platform, data and home directories and secret storage', async ({ core }) => {
    const info = await core.app.info();
    expect(info.contractVersion).toBe(CONTRACT_VERSION);
    expect(['darwin', 'win32', 'linux']).toContain(info.platform);
    expect(info.dataDir).not.toBe('');
    expect(info.homeDir).not.toBe('');
    expect(typeof info.secretStorage.weak).toBe('boolean');
  });

  test('builds a diagnostics text bundle', async ({ core }) => {
    const { text } = await core.app.diagnostics();
    expect(text).toContain(CONTRACT_VERSION);
    expect(text).toContain('postgres');
  });

  test('openInEditor answers UNSUPPORTED while no editor command is set', async ({ core }) => {
    await expect(
      core.app.openInEditor({ path: '/tmp/suite-no-such-file.php', line: 3 }),
    ).rejects.toMatchObject({
      code: 'UNSUPPORTED',
    });
  });
});
