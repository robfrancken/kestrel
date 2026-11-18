import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { openInEditor, type SpawnLike } from '#core/editor/open';
import { programApprover, type ApproveProgram } from '#core/programs/approve';
import { createMemoryStore } from '#core/store/memory';
import type { AppStore, ProjectRecordData } from '#core/store/types';
import { fakeMain } from '../runtime/fakes';

// app.openInEditor (suite principles §5.3): the user's editor command, spawned detached without a shell; paths map
// from Project roots and never leave them.

// Every file-system call the code under test makes, so a refused path can be shown never to reach one.
const { fsCalls, counted } = vi.hoisted(() => {
  const fsCalls = { count: 0 };
  const counted =
    <A extends unknown[], R>(fn: (...args: A) => R) =>
    (...args: A): R => {
      fsCalls.count++;
      return fn(...args);
    };
  return { fsCalls, counted };
});
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>();
  return { ...real, realpath: counted(real.realpath), stat: counted(real.stat), lstat: counted(real.lstat) };
});
vi.mock('node:fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs')>();
  return {
    ...real,
    existsSync: counted(real.existsSync),
    statSync: counted(real.statSync),
    lstatSync: counted(real.lstatSync),
  };
});

const data: ProjectRecordData = {
  name: 'shop',
  color: null,
  environments: [{ key: 'local', name: 'Local', tag: 'local' }],
  detected: {
    laravel: false,
    phpConstraint: null,
    nodeEngines: null,
    gitRemote: null,
    defaultBranch: null,
    envDatabase: null,
  },
  lastGoodFile: null,
};

interface Spawned {
  command: string;
  args: string[];
  options: Record<string, unknown>;
  unrefs: number;
}

/** A spawn that records its call and then reports the start, or the given error code. */
function fakeSpawn(fail?: string): SpawnLike & { calls: Spawned[] } {
  const calls: Spawned[] = [];
  const spawn = ((command: string, args: string[], options: Record<string, unknown>) => {
    const child = Object.assign(new EventEmitter(), {
      unref() {
        call.unrefs++;
      },
    });
    const call: Spawned = { command, args, options, unrefs: 0 };
    calls.push(call);
    queueMicrotask(() =>
      fail ? child.emit('error', Object.assign(new Error(fail), { code: fail })) : child.emit('spawn'),
    );
    return child;
  }) as unknown as SpawnLike & { calls: Spawned[] };
  spawn.calls = calls;
  return spawn;
}

/** Every program is approved (the approval itself is tested at the end). */
const approved: ApproveProgram = () => Promise.resolve();

/** Where this platform's editor launchers are, and the launcher of each name there (`.exe` on Windows). */
const WINDOWS = process.platform === 'win32';
const LAUNCHERS = WINDOWS ? 'C:\\Tools' : '/usr/local/bin';
const launcher = (name: string): string => (WINDOWS ? `${LAUNCHERS}\\${name}.exe` : `${LAUNCHERS}/${name}`);

/** Every editor's launcher is in LAUNCHERS, on PATH, and every program is approved. */
const editor = {
  approve: approved,
  env: { PATH: LAUNCHERS },
  exists: (file: string) => file === launcher((WINDOWS ? path.win32 : path.posix).parse(file).name),
};

let dir: string;
let root: string;
let store: AppStore;
let projectId: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'suite-editor-'));
  root = path.join(dir, 'shop');
  mkdirSync(path.join(root, 'app'), { recursive: true });
  writeFileSync(path.join(root, 'app', 'User.php'), '<?php');
  store = createMemoryStore();
  projectId = store.projects.insert({ rootPath: root, data }).id;
  store.settings.set('shell.editorCommand', 'code -g {path}:{line}:{column}');
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function symlinkOrSkip(target: string, at: string, skip: (note: string) => void): void {
  try {
    symlinkSync(target, at);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EPERM') skip('symlinks need a privilege here');
    throw error;
  }
}

describe('openInEditor', () => {
  it('spawns the editor detached, without a shell, and lets it go', async () => {
    const spawn = fakeSpawn();
    const file = path.join(root, 'app', 'User.php');
    await openInEditor({ path: file, line: 12 }, { ...editor, store, spawn });
    expect(spawn.calls).toHaveLength(1);
    expect(spawn.calls[0]).toMatchObject({
      command: launcher('code'),
      args: ['-g', `${file}:12:1`],
      options: { detached: true, stdio: 'ignore', shell: false },
      unrefs: 1,
    });
  });

  it('passes a path full of shell syntax as one argument', async () => {
    const spawn = fakeSpawn();
    const file = path.join(dir, 'a b; rm -rf ~ $(id).php');
    writeFileSync(file, '');
    store.settings.set('shell.editorCommand', 'subl {path}');
    await openInEditor({ path: file }, { ...editor, store, spawn });
    expect(spawn.calls[0]?.args).toEqual([file]);
    expect(spawn.calls[0]?.options['shell']).toBe(false);
  });

  it("runs a bare program from its install folder when the app's PATH doesn't have it", async () => {
    const spawn = fakeSpawn();
    store.settings.set('shell.editorCommand', 'subl {path}');
    const file = path.join(root, 'app', 'User.php');
    await openInEditor(
      { path: file },
      {
        store,
        spawn,
        approve: approved,
        platform: 'darwin',
        env: { PATH: '/usr/bin:/bin' },
        home: '/Users/me',
        exists: (candidate) => candidate === '/opt/homebrew/bin/subl',
      },
    );
    expect(spawn.calls[0]).toMatchObject({ command: '/opt/homebrew/bin/subl', args: [file] });
  });

  it('answers UNSUPPORTED with a hint when no editor command is set', async () => {
    store.settings.set('shell.editorCommand', '');
    await expect(
      openInEditor({ path: path.join(root, 'app', 'User.php') }, { ...editor, store, spawn: fakeSpawn() }),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED', hint: 'Settings → General → Editor command' });
  });

  it('answers TOOL_NOT_FOUND naming the program when it cannot be started', async () => {
    store.settings.set('shell.editorCommand', 'no-such-editor {path}');
    const error = await openInEditor(
      { path: path.join(root, 'app', 'User.php') },
      { ...editor, store, spawn: fakeSpawn('ENOENT') },
    ).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'TOOL_NOT_FOUND' });
    expect((error as { data?: unknown }).data).toBeUndefined(); // the user's own command has no tool id
    expect((error as Error).message).toContain('no-such-editor');
  });

  it("joins a relative path to the Project's folder", async () => {
    const spawn = fakeSpawn();
    await openInEditor({ path: 'app/User.php', projectId }, { ...editor, store, spawn });
    expect(spawn.calls[0]?.args).toEqual(['-g', `${path.join(root, 'app', 'User.php')}:1:1`]);
  });

  it('maps a path under remoteRoot onto the Project folder', async () => {
    const spawn = fakeSpawn();
    await openInEditor(
      {
        path: '/var/www/shop/current/app/User.php',
        line: 4,
        column: 2,
        projectId,
        remoteRoot: '/var/www/shop/current/',
      },
      { ...editor, store, spawn },
    );
    expect(spawn.calls[0]?.args).toEqual(['-g', `${path.join(root, 'app', 'User.php')}:4:2`]);
  });

  it.each([
    ['a relative path', { path: '../outside.php' }],
    [
      'a remote path',
      { path: '/var/www/shop/current/../../../etc/passwd', remoteRoot: '/var/www/shop/current' },
    ],
    [
      'a remote path inside a segment',
      { path: '/var/www/shop/current/app/../../x.php', remoteRoot: '/var/www/shop/current' },
    ],
  ])('refuses %s that leaves the Project folder with INVALID_INPUT', async (_what, input) => {
    writeFileSync(path.join(dir, 'outside.php'), '');
    const spawn = fakeSpawn();
    await expect(openInEditor({ ...input, projectId }, { ...editor, store, spawn })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    expect(spawn.calls).toEqual([]);
  });

  it('refuses a relative path without a Project, and remoteRoot without one', async () => {
    await expect(
      openInEditor({ path: 'app/User.php' }, { ...editor, store, spawn: fakeSpawn() }),
    ).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    await expect(
      openInEditor(
        { path: '/var/www/x.php', remoteRoot: '/var/www' },
        { ...editor, store, spawn: fakeSpawn() },
      ),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('answers NOT_FOUND for a missing file or an unknown Project', async () => {
    const missing = path.join(root, 'app', 'Gone.php');
    const error = await openInEditor({ path: missing }, { ...editor, store, spawn: fakeSpawn() }).catch(
      (e: unknown) => e,
    );
    expect(error).toMatchObject({ code: 'NOT_FOUND' });
    expect((error as Error).message).toContain(missing);
    await expect(
      openInEditor({ path: 'app/User.php', projectId: 'nope' }, { ...editor, store, spawn: fakeSpawn() }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  // A lookup alone can reach the network: Windows connects to the share (and hands it the user's NTLM hash), macOS
  // automounts the host. The forms are refused on every platform, before any file-system call.
  it.each([
    ['a UNC path', '\\\\attacker\\share\\a.php'],
    ['a forward-slash UNC path', '//attacker/share/a.php'],
    ['a mixed-slash UNC path', '/\\attacker\\share\\a.php'],
    ['a long UNC path', '\\\\?\\UNC\\attacker\\share\\a.php'],
    ['a long local path', '\\\\?\\C:\\a.php'],
    ['a device path', '\\\\.\\pipe\\a'],
    ['an NT object path', '\\??\\C:\\a.php'],
  ])('refuses %s before touching the file system, with or without a Project', async (_what, file) => {
    for (const platform of ['win32', 'darwin', 'linux'] as const)
      for (const input of [{ path: file }, { path: file, projectId }]) {
        const spawn = fakeSpawn();
        fsCalls.count = 0;
        await expect(openInEditor(input, { ...editor, store, spawn, platform })).rejects.toMatchObject({
          code: 'INVALID_INPUT',
        });
        expect(fsCalls.count).toBe(0);
        expect(spawn.calls).toEqual([]);
      }
  });

  // The same paths the grants refuse (files/paths.ts remoteLocation and inMagicFolder, ROB-138): APFS folds the
  // Kelvin sign and ſ into ASCII letters, and /.vol/<device>/<file id> reaches /net by the root folder's id. All of
  // /Network too, where directory services can mount more than Servers.
  it.each([
    ['/net'],
    ['/net/attacker/a.php'],
    ['/NET/attacker/a.php'],
    ['/Network/Servers/attacker/a.php'],
    ['/NetworK/Servers/h/x'],
    ['/Network/ſervers/h/x'],
    ['/Network/Library/x'],
    ['/NetworK/Users/x'],
    ['/System/Volumes/Data/Network/Applications/x'],
    ['/private/../net/attacker/a.php'],
    ['/System/Volumes/Data/net/attacker/a.php'],
    ['/System/Volumes/Data/Network/Servers/attacker/a.php'],
    ['/.vol/1/2/net/h/x'],
  ])('refuses the automounted %s on macOS before touching the file system', async (file) => {
    for (const input of [{ path: file }, { path: file, projectId }]) {
      const spawn = fakeSpawn();
      fsCalls.count = 0;
      await expect(
        openInEditor(input, { ...editor, store, spawn, platform: 'darwin' }),
      ).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      });
      expect(fsCalls.count).toBe(0);
      expect(spawn.calls).toEqual([]);
    }
  });

  it.each([['/net/attacker/a.php'], ['/proc/self/root/etc/passwd']])(
    'refuses %s on Linux before touching the file system',
    async (file) => {
      const spawn = fakeSpawn();
      fsCalls.count = 0;
      await expect(
        openInEditor({ path: file }, { ...editor, store, spawn, platform: 'linux' }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
      expect(fsCalls.count).toBe(0);
      expect(spawn.calls).toEqual([]);
    },
  );

  // A relative path stays in the Project's folder, so it never means /net, even for a core started from /.
  it("opens a Project path under a folder named net, whatever the core's working folder", async () => {
    mkdirSync(path.join(root, 'net', 'h'), { recursive: true });
    writeFileSync(path.join(root, 'net', 'h', 'x.php'), '<?php');
    const cwd = vi.spyOn(process, 'cwd').mockReturnValue('/');
    try {
      const spawn = fakeSpawn();
      await openInEditor({ path: 'net/h/x.php', projectId }, { ...editor, store, spawn, platform: 'darwin' });
      expect(spawn.calls[0]?.args).toEqual(['-g', `${path.join(root, 'net', 'h', 'x.php')}:1:1`]);
    } finally {
      cwd.mockRestore();
    }
  });

  it('opens an absolute path inside the Project', async () => {
    const spawn = fakeSpawn();
    const file = path.join(root, 'app', 'User.php');
    await openInEditor({ path: file, projectId }, { ...editor, store, spawn });
    expect(spawn.calls[0]?.args).toEqual(['-g', `${file}:1:1`]);
  });

  it('refuses an absolute path outside the Project with INVALID_INPUT', async () => {
    const file = path.join(dir, 'outside.php');
    writeFileSync(file, '');
    const spawn = fakeSpawn();
    await expect(openInEditor({ path: file, projectId }, { ...editor, store, spawn })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    expect(spawn.calls).toEqual([]);
  });

  it.for([
    ['a relative path', { path: 'app/Out.php' }],
    ['an absolute path', { path: '<root>/app/Out.php' }],
    ['a remote path', { path: '/var/www/shop/app/Out.php', remoteRoot: '/var/www/shop' }],
    ['a path through a linked folder', { path: 'linked/outside.php' }],
  ] as const)('refuses %s whose link leads out of the Project', async ([, input], { skip }) => {
    const outsideFile = path.join(dir, 'outside.php');
    writeFileSync(outsideFile, '');
    symlinkOrSkip(outsideFile, path.join(root, 'app', 'Out.php'), skip);
    symlinkOrSkip(dir, path.join(root, 'linked'), skip);
    const spawn = fakeSpawn();
    const error = await openInEditor(
      { ...input, path: input.path.replace('<root>', root), projectId },
      { ...editor, store, spawn },
    ).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'INVALID_INPUT' });
    expect((error as Error).message).not.toContain(dir);
    expect(spawn.calls).toEqual([]);
  });

  it('opens a link that stays inside the Project', async ({ skip }) => {
    symlinkOrSkip(path.join(root, 'app', 'User.php'), path.join(root, 'app', 'Alias.php'), skip);
    const spawn = fakeSpawn();
    await openInEditor({ path: 'app/Alias.php', projectId }, { ...editor, store, spawn });
    expect(spawn.calls[0]?.args).toEqual(['-g', `${path.join(root, 'app', 'Alias.php')}:1:1`]);
  });

  // A folder can bring its own workspace settings and tasks into the editor; only the Project's own folder opens.
  it.each([
    ['without a Project', () => ({ path: path.join(root, 'app') })],
    ['inside the Project', () => ({ path: 'app', projectId })],
    ['outside the Project, without one', () => ({ path: dir })],
  ])('refuses a folder %s with INVALID_INPUT naming it', async (_what, input) => {
    const spawn = fakeSpawn();
    const error = await openInEditor(input(), { ...editor, store, spawn }).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'INVALID_INPUT' });
    expect((error as Error).message).toContain(path.resolve(root, input().path));
    expect(spawn.calls).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')('refuses a device without a Project', async () => {
    const spawn = fakeSpawn();
    await expect(openInEditor({ path: '/dev/null' }, { ...editor, store, spawn })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    expect(spawn.calls).toEqual([]);
  });

  it("opens the Project's own folder (Home's Open in editor)", async () => {
    const spawn = fakeSpawn();
    await openInEditor({ path: root, projectId }, { ...editor, store, spawn });
    expect(spawn.calls[0]?.args).toEqual(['-g', `${root}:1:1`]);
  });
});

// ROB-121: shell.editorCommand is a program the user configured, so it starts only once they approved it in main's
// "Run a program?" box, for that program and that command template.
describe('openInEditor asks before the editor first runs', () => {
  it('the editor command asks once per template', async () => {
    const main = fakeMain();
    const approve = programApprover({ windowId: 'w1' }, { store, main: main.main });
    const spawn = fakeSpawn();
    const open = () =>
      openInEditor({ path: path.join(root, 'app', 'User.php') }, { ...editor, approve, store, spawn });
    await open();
    await open();
    store.settings.set('shell.editorCommand', 'code --wait {path}');
    await open();
    const asked = { windowId: 'w1', use: 'editor', name: '', program: launcher('code') };
    expect(main.programs).toEqual([
      { ...asked, args: ['code -g {path}:{line}:{column}'] },
      { ...asked, args: ['code --wait {path}'] },
    ]);
    expect(spawn.calls).toHaveLength(3);
  });

  it('starts nothing when the user declines', async () => {
    const main = fakeMain({ confirmProgram: false });
    const approve = programApprover({ windowId: 'w1' }, { store, main: main.main });
    const spawn = fakeSpawn();
    await expect(
      openInEditor({ path: path.join(root, 'app', 'User.php') }, { ...editor, approve, store, spawn }),
    ).rejects.toMatchObject({
      code: 'PROMPT_CANCELLED',
      message: 'Run a program? was declined for your editor',
    });
    expect(spawn.calls).toEqual([]);
  });

  it('asks about a Windows launcher by its own path, not cmd.exe', async () => {
    const main = fakeMain();
    const approve = programApprover({ windowId: 'w1' }, { store, main: main.main });
    const spawn = fakeSpawn();
    await openInEditor(
      { path: path.join(root, 'app', 'User.php') },
      {
        approve,
        store,
        spawn,
        platform: 'win32',
        env: { PATH: 'C:\\Tools', ComSpec: 'C:\\Windows\\system32\\cmd.exe' },
        exists: (file) => file === 'C:\\Tools\\code.cmd',
      },
    );
    expect(main.programs.map((use) => use.program)).toEqual(['C:\\Tools\\code.cmd']);
    expect(spawn.calls[0]?.command).toBe('C:\\Windows\\system32\\cmd.exe');
  });

  // Looking a UNC or device path up opens an SMB connection (and hands it the user's NTLM hash) before the box, and an
  // imported settings file can set the editor command: on Windows a program named by a path must be a drive path.
  it.each([
    ['a UNC path', '\\\\attacker\\share\\code.exe'],
    ['a forward-slash UNC path', '//attacker/share/code.exe'],
    ['a device path', '\\\\.\\pipe\\code'],
    ['a long path', '\\\\?\\C:\\Tools\\code.exe'],
    ['a path rooted without a drive', '\\Tools\\code.exe'],
    ['a relative path', 'Tools\\code.exe'],
    ['a drive-relative path', 'C:code.exe'],
  ])('refuses %s as the Windows editor program before looking it up', async (_what, program) => {
    const exists = vi.fn(() => true);
    const approve = vi.fn(approved);
    const spawn = fakeSpawn();
    store.settings.set('shell.editorCommand', `${program} {path}`);
    const error = await openInEditor(
      { path: path.join(root, 'app', 'User.php') },
      { approve, store, spawn, platform: 'win32', env: { PATH: 'C:\\Tools' }, exists },
    ).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'TOOL_NOT_FOUND' });
    expect(exists).not.toHaveBeenCalled();
    expect(approve).not.toHaveBeenCalled();
    expect(spawn.calls).toEqual([]);
  });

  it('refuses a program it cannot find, without asking or starting anything', async () => {
    const approve = vi.fn(approved);
    const spawn = fakeSpawn();
    const error = await openInEditor(
      { path: path.join(root, 'app', 'User.php') },
      { approve, store, spawn, env: { PATH: '' }, exists: () => false },
    ).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'TOOL_NOT_FOUND' });
    expect((error as Error).message).toContain('code');
    expect(approve).not.toHaveBeenCalled();
    expect(spawn.calls).toEqual([]);
  });
});
