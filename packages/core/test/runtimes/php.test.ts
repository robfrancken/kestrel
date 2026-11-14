import { suiteError } from '@suite/contracts';
import { describe, expect, it, vi } from 'vitest';

import type { ApproveProgram, ProgramUse } from '#core/programs/approve';
import type { RuntimeSearch } from '#core/runtimes/candidates';
import {
  findPhp,
  phpCandidates,
  phpRuntimes,
  phpVersion,
  phpVersionId,
  type PhpSearch,
} from '#core/runtimes/php';

import { fakeFs as fakeRuntimeFs } from './fake-fs';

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

const fakeFs = (files: string[]) => ({
  isFile: (file: string) => files.includes(file),
  list: () => [],
  head: () => null,
  isRealFolder: () => false,
});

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

  // Local sites design §6.1, D11: Lerd's `php` first on PATH starts a container when it runs, so detection never runs
  // it; Herd's shim runs as the binary it picks.
  it('never runs a wrapper, and runs Herd’s shim as the binary it picks', async () => {
    const heads: Record<string, string> = {
      '/lerd/php': '#!/bin/sh\nexec "$LERD" php "$@"\n',
      '/herd/bin/php': '#!/bin/sh\nexec "$(dirname "$0")/php84" "$@"\n',
    };
    const fs = {
      ...fakeFs(['/lerd/php', '/herd/bin/php', '/herd/bin/php84']),
      head: (file: string) => (file in heads ? Buffer.from(heads[file]!) : null),
    };
    const run = vi.fn((binary: string) => Promise.resolve(binary === '/herd/bin/php84' ? '8.4.1' : null));
    const found = await findPhp('', notAsked, {
      run,
      search: { pathEnv: '/lerd:/herd/bin', platform: 'linux', home: '/Users/ada', fs },
    });
    expect(found).toEqual({ binary: '/herd/bin/php84', version: '8.4.1' });
    expect(run.mock.calls.map(([binary]) => binary)).toEqual(['/herd/bin/php84']);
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

  // B9: Lerd's wrapper, picked as code's PHP, runs as asked; it answers through its container, so it gets longer.
  it('runs a wrapper the setting names, with longer for its version, and says which it is', async () => {
    const approve = approving();
    const fs = {
      ...fakeFs(['/Users/ada/.local/share/lerd/bin/php']),
      head: () => Buffer.from('#!/bin/sh\nexec "$LERD" php "$@"\n'),
    };
    const run = vi.fn<typeof phpVersion>(() => Promise.resolve('8.4.15'));
    const found = await findPhp('/Users/ada/.local/share/lerd/bin/php', approve, {
      run,
      search: { pathEnv: '', platform: 'darwin', home: '/Users/ada', fs },
    });
    expect(found).toEqual({
      binary: '/Users/ada/.local/share/lerd/bin/php',
      version: '8.4.15',
      wrapper: 'lerd',
    });
    expect(approve.asked).toEqual([
      { use: 'php', name: '', program: '/Users/ada/.local/share/lerd/bin/php', args: [] },
    ]);
    expect(run).toHaveBeenCalledWith('/Users/ada/.local/share/lerd/bin/php', 20_000);
    // PHP itself keeps the 5 s.
    const binary = vi.fn<typeof phpVersion>(() => Promise.resolve('8.2.0'));
    await findPhp('/opt/php', approve, { run: binary, search: search('linux', ['/opt/php']) });
    expect(binary).toHaveBeenCalledWith('/opt/php');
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
    await expect(findPhp('/definitely/not/php', notAsked)).rejects.toMatchObject({
      code: 'TOOL_NOT_FOUND',
      data: { tool: 'php' },
    });
  });
});

describe('phpVersionId', () => {
  it('compares major.minor', () => {
    expect(phpVersionId('8.1.0')).toBe(801);
    expect(phpVersionId('7.4.33')).toBe(704);
    expect(phpVersionId('8.10.1-dev')).toBe(810);
  });
});

describe('phpRuntimes', () => {
  const herd = '/Users/ada/Library/Application Support/Herd/bin';
  const lerd = '/Users/ada/.local/share/lerd/bin/php';
  const mac = (files: Record<string, string | null>, pathEnv = ''): RuntimeSearch => ({
    platform: 'darwin',
    home: '/Users/ada',
    pathEnv,
    env: {},
    fs: fakeRuntimeFs('darwin', files),
  });

  it('lists every candidate with its version, source and wrapper', async () => {
    const versions: Record<string, string> = {
      '/opt/homebrew/bin/php': '8.4.3',
      '/opt/homebrew/opt/php@8.3/bin/php': '8.3.12',
      '/opt/local/bin/php82': '8.2.27',
    };
    const run = vi.fn((binary: string) => Promise.resolve(versions[binary] ?? null));
    const search = mac(
      {
        [lerd]: '#!/bin/sh\nexec lerd php "$@"\n',
        '/opt/homebrew/bin/php': null,
        '/opt/homebrew/opt/php@8.3/bin/php': null,
        '/opt/local/bin/php82': null,
      },
      '/Users/ada/.local/share/lerd/bin:/opt/homebrew/bin',
    );
    expect(await phpRuntimes(search, run)).toEqual([
      { binary: lerd, version: '', source: 'path', wrapper: 'lerd', usable: false },
      { binary: '/opt/homebrew/bin/php', version: '8.4.3', source: 'homebrew', wrapper: null, usable: true },
      {
        binary: '/opt/homebrew/opt/php@8.3/bin/php',
        version: '8.3.12',
        source: 'homebrew',
        wrapper: null,
        usable: true,
      },
      { binary: '/opt/local/bin/php82', version: '8.2.27', source: 'macports', wrapper: null, usable: true },
    ]);
    // A wrapper never runs: its version would start a container, or pull an image.
    expect(run.mock.calls.map(([binary]) => binary)).not.toContain(lerd);
  });

  it("lists Herd's shim as the php8x it runs, once", async () => {
    const run = vi.fn((binary: string) => Promise.resolve(binary.endsWith('php84') ? '8.4.1' : null));
    const search = mac({
      [`${herd}/php`]: '#!/bin/bash\n"$(dirname "$0")/php84" "$@"\n',
      [`${herd}/php84`]: null,
    });
    expect(await phpRuntimes(search, run)).toEqual([
      { binary: `${herd}/php84`, version: '8.4.1', source: 'herd', wrapper: null, usable: true },
    ]);
    expect(run.mock.calls.map(([binary]) => binary)).toEqual([`${herd}/php84`]);
  });

  it('runs a host script it cannot resolve, and skips a candidate whose version cannot be read', async () => {
    const script = '/Users/ada/bin/php';
    const run = vi.fn((binary: string) => Promise.resolve(binary === script ? '8.3.0' : null));
    const search = mac(
      { [script]: '#!/bin/sh\nexec /usr/bin/php "$@"\n', '/usr/bin/php': null },
      '/Users/ada/bin',
    );
    expect(await phpRuntimes(search, run)).toEqual([
      { binary: script, version: '8.3.0', source: 'path', wrapper: null, usable: true },
    ]);
  });

  it('never runs a .bat it cannot resolve on Windows, since that needs a shell', async () => {
    const bat = 'C:\\tools\\php.bat';
    const run = vi.fn(() => Promise.resolve('8.3.0'));
    const search: RuntimeSearch = {
      platform: 'win32',
      home: 'C:\\Users\\ada',
      pathEnv: 'C:\\tools',
      env: {},
      fs: fakeRuntimeFs('win32', { [bat]: '@echo off\r\n"C:\\php\\php.exe" %*\r\n' }),
    };
    expect(await phpRuntimes(search, run)).toEqual([]);
    expect(run).not.toHaveBeenCalled();
  });
});
