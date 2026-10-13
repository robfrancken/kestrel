import { describe, expect, it } from 'vitest';

import { findPhp, phpCandidates, phpVersion, phpVersionId, type PhpSearch } from '../../src/applets/code/php';

// Run-code design §3.3: finding the local php.

const fakeFs = (files: string[]) => ({ isFile: (file: string) => files.includes(file), list: () => [] });

const search = (platform: NodeJS.Platform, files: string[], pathEnv?: string): PhpSearch => ({
  pathEnv,
  platform,
  home: platform === 'win32' ? 'C:\\Users\\ada' : '/Users/ada',
  fs: fakeFs(files),
});

describe('phpCandidates', () => {
  it('tries PATH, then Herd, Homebrew and /usr/bin/php on macOS', () => {
    const all = [
      '/usr/bin/php',
      '/usr/local/bin/php',
      '/opt/homebrew/bin/php',
      '/Users/ada/Library/Application Support/Herd/bin/php',
      '/custom/bin/php',
    ];
    expect(phpCandidates(search('darwin', all, '/custom/bin:/nope'))).toEqual([
      '/custom/bin/php',
      '/Users/ada/Library/Application Support/Herd/bin/php',
      '/opt/homebrew/bin/php',
      '/usr/local/bin/php',
      '/usr/bin/php',
    ]);
  });

  it('lists each file once and only files that exist', () => {
    expect(phpCandidates(search('linux', ['/usr/bin/php'], '/usr/bin:/bin'))).toEqual(['/usr/bin/php']);
    expect(phpCandidates(search('linux', [], '/usr/bin'))).toEqual([]);
  });

  it('looks for php.exe on PATH and Herd on Windows', () => {
    const files = ['C:\\php\\php.exe', 'C:\\Users\\ada\\.config\\herd\\bin\\php.bat'];
    expect(phpCandidates(search('win32', files, 'C:\\php;C:\\Windows'))).toEqual(files);
  });
});

describe('findPhp', () => {
  it('detects the first candidate that runs', async () => {
    const versions: Record<string, string | null> = { '/a/php': null, '/b/php': '8.3.1' };
    const found = await findPhp('', {
      run: (binary) => Promise.resolve(versions[binary] ?? null),
      search: search('linux', ['/a/php', '/b/php'], '/a:/b'),
    });
    expect(found).toEqual({ binary: '/b/php', version: '8.3.1' });
  });

  it('gives null when detection finds nothing', async () => {
    expect(
      await findPhp('', { run: () => Promise.resolve(null), search: search('linux', [], '') }),
    ).toBeNull();
  });

  it('uses the setting, and rejects TOOL_NOT_FOUND when it does not run', async () => {
    expect(await findPhp('/opt/php', { run: () => Promise.resolve('8.2.0') })).toEqual({
      binary: '/opt/php',
      version: '8.2.0',
    });
    await expect(findPhp('/missing/php', { run: () => Promise.resolve(null) })).rejects.toMatchObject({
      code: 'TOOL_NOT_FOUND',
    });
  });

  it('runs a real missing binary as not found', async () => {
    expect(await phpVersion('/definitely/not/php')).toBeNull();
    await expect(findPhp('/definitely/not/php')).rejects.toMatchObject({ code: 'TOOL_NOT_FOUND' });
  });
});

describe('phpVersionId', () => {
  it('compares major.minor', () => {
    expect(phpVersionId('8.1.0')).toBe(801);
    expect(phpVersionId('7.4.33')).toBe(704);
    expect(phpVersionId('8.10.1-dev')).toBe(810);
  });
});
