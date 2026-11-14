import { chmod, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { nodeFiles } from '../src/files';

// The real file system, on the host: modes and symlinks only mean something on macOS and Linux.
describe.skipIf(process.platform === 'win32')('nodeFiles', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'mcp-files-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('reports a folder and a file with their mode and owner', async () => {
    await chmod(dir, 0o700);
    const file = join(dir, 'bridge.json');
    await writeFile(file, '{}', { mode: 0o600 });
    expect(await nodeFiles.facts(dir)).toMatchObject({
      kind: 'directory',
      mode: 0o700,
      uid: process.getuid?.(),
    });
    expect(await nodeFiles.read(file, 4096)).toEqual({
      facts: { kind: 'file', mode: 0o600, uid: process.getuid?.(), size: 2 },
      bytes: new TextEncoder().encode('{}'),
    });
  });

  it('never follows a symlink', async () => {
    const file = join(dir, 'real.json');
    await writeFile(file, '{}', { mode: 0o600 });
    await symlink(file, join(dir, 'bridge.json'));
    expect((await nodeFiles.facts(join(dir, 'bridge.json'))).kind).toBe('symlink');
    await expect(nodeFiles.read(join(dir, 'bridge.json'), 4096)).rejects.toMatchObject({ code: 'ELOOP' });
  });

  it('reads nothing from a file over the limit', async () => {
    const file = join(dir, 'bridge.json');
    await writeFile(file, 'x'.repeat(5000), { mode: 0o600 });
    expect(await nodeFiles.read(file, 4096)).toMatchObject({ facts: { size: 5000 }, bytes: null });
  });
});
