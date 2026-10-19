import { suiteError } from '@suite/contracts';
import { describe, expect, it, vi } from 'vitest';

import { findPhp, phpCandidates, phpVersion, phpVersionId, type PhpSearch } from '#core/applets/code/php';
import type { ApproveProgram, ProgramUse } from '#core/programs/approve';

// Run-code design §3.3: finding the local php.

/** Detection, and a setting that names no file, never ask (ROB-121). */
const notAsked: ApproveProgram = (use) => Promise.reject(new Error(`asked to run ${use.program}`));

/** Approves every program, recording each one asked about. */
function approving(): ApproveProgram & { asked: ProgramUse[] } {
  const asked: ProgramUse[] = [];
  return Object.assign(
    (use: ProgramUse) => {
      asked.push(use);
      return Promise.resolve();
    },
    { asked },
  );
}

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
    const found = await findPhp('', notAsked, {
      run: (binary) => Promise.resolve(versions[binary] ?? null),
      search: search('linux', ['/a/php', '/b/php'], '/a:/b'),
    });
    expect(found).toEqual({ binary: '/b/php', version: '8.3.1' });
  });

  it('gives null when detection finds nothing', async () => {
    expect(
      await findPhp('', notAsked, { run: () => Promise.resolve(null), search: search('linux', [], '') }),
    ).toBeNull();
  });

  it('uses the setting once approved, and rejects TOOL_NOT_FOUND when it does not run', async () => {
    const approve = approving();
    const opt = { search: search('linux', ['/opt/php']) };
    expect(await findPhp('/opt/php', approve, { ...opt, run: () => Promise.resolve('8.2.0') })).toEqual({
      binary: '/opt/php',
      version: '8.2.0',
    });
    expect(approve.asked).toEqual([{ use: 'php', name: '', program: '/opt/php', args: [] }]);
    await expect(
      findPhp('/opt/php', approve, { ...opt, run: () => Promise.resolve(null) }),
    ).rejects.toMatchObject({
      code: 'TOOL_NOT_FOUND',
    });
  });

  it('runs nothing the user declined', async () => {
    const run = vi.fn(() => Promise.resolve('8.2.0'));
    const declined: ApproveProgram = () => Promise.reject(suiteError('PROMPT_CANCELLED', 'declined'));
    await expect(
      findPhp('/opt/php', declined, { run, search: search('linux', ['/opt/php']) }),
    ).rejects.toMatchObject({ code: 'PROMPT_CANCELLED' });
    expect(run).not.toHaveBeenCalled();
  });

  // ROB-121: what is approved is an absolute path, so a bare name is found on PATH first, as pre-connect does.
  it('finds a bare name in the setting on PATH, and asks about that path', async () => {
    const approve = approving();
    const found = await findPhp('php', approve, {
      run: () => Promise.resolve('8.4.0'),
      search: search('linux', ['/usr/local/bin/php'], 'bin:/usr/local/bin'),
    });
    expect(found).toEqual({ binary: '/usr/local/bin/php', version: '8.4.0' });
    expect(approve.asked.map((use) => use.program)).toEqual(['/usr/local/bin/php']);
  });

  // An app started from the Finder gets launchd's PATH: the bare name is found where pre-connect finds its program.
  it("finds a bare name in the install folders a GUI app's PATH misses, never in a relative PATH folder", async () => {
    const approve = approving();
    const run = () => Promise.resolve('8.4.0');
    const finder = search('darwin', ['/opt/homebrew/bin/php'], '/usr/bin:/bin');
    expect(await findPhp('php', approve, { run, search: finder })).toEqual({
      binary: '/opt/homebrew/bin/php',
      version: '8.4.0',
    });
    const relative = search('linux', ['bin/php', '/usr/bin/php'], 'bin:/usr/bin');
    expect(await findPhp('php', approve, { run, search: relative })).toEqual({
      binary: '/usr/bin/php',
      version: '8.4.0',
    });
    expect(approve.asked.map((use) => use.program)).toEqual(['/opt/homebrew/bin/php', '/usr/bin/php']);
  });

  it('rejects TOOL_NOT_FOUND without asking for a setting that names no file, or a relative path', async () => {
    const run = vi.fn(() => Promise.resolve('8.2.0'));
    const files = search('linux', ['bin/php', 'php'], 'bin');
    for (const setting of ['/missing/php', 'bin/php', 'php'])
      await expect(findPhp(setting, notAsked, { run, search: files })).rejects.toMatchObject({
        code: 'TOOL_NOT_FOUND',
      });
    expect(run).not.toHaveBeenCalled();
  });

  it('runs a real missing binary as not found', async () => {
    expect(await phpVersion('/definitely/not/php')).toBeNull();
    await expect(findPhp('/definitely/not/php', notAsked)).rejects.toMatchObject({ code: 'TOOL_NOT_FOUND' });
  });
});

describe('phpVersionId', () => {
  it('compares major.minor', () => {
    expect(phpVersionId('8.1.0')).toBe(801);
    expect(phpVersionId('7.4.33')).toBe(704);
    expect(phpVersionId('8.10.1-dev')).toBe(810);
  });
});
