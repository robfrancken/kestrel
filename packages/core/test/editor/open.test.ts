import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { openInEditor, type SpawnLike } from '#core/editor/open';
import { createMemoryStore } from '#core/store/memory';
import type { AppStore, ProjectRecordData } from '#core/store/types';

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
    // No launcher found anywhere: the name runs as it is.
    await openInEditor({ path: file, line: 12 }, { store, spawn, env: { PATH: '' }, exists: () => false });
    expect(spawn.calls).toHaveLength(1);
    expect(spawn.calls[0]).toMatchObject({
      command: 'code',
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
    await openInEditor({ path: file }, { store, spawn });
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
      openInEditor({ path: path.join(root, 'app', 'User.php') }, { store, spawn: fakeSpawn() }),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED', hint: 'Settings → General → Editor command' });
  });

  it('answers TOOL_NOT_FOUND naming the program when it cannot be started', async () => {
    store.settings.set('shell.editorCommand', 'no-such-editor {path}');
    const error = await openInEditor(
      { path: path.join(root, 'app', 'User.php') },
      { store, spawn: fakeSpawn('ENOENT') },
    ).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'TOOL_NOT_FOUND' });
    expect((error as Error).message).toContain('no-such-editor');
  });

  it("joins a relative path to the Project's folder", async () => {
    const spawn = fakeSpawn();
    await openInEditor({ path: 'app/User.php', projectId }, { store, spawn });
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
      { store, spawn },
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
    await expect(openInEditor({ ...input, projectId }, { store, spawn })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    expect(spawn.calls).toEqual([]);
  });

  it('refuses a relative path without a Project, and remoteRoot without one', async () => {
    await expect(openInEditor({ path: 'app/User.php' }, { store, spawn: fakeSpawn() })).rejects.toMatchObject(
      {
        code: 'INVALID_INPUT',
      },
    );
    await expect(
      openInEditor({ path: '/var/www/x.php', remoteRoot: '/var/www' }, { store, spawn: fakeSpawn() }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('answers NOT_FOUND for a missing file or an unknown Project', async () => {
    const missing = path.join(root, 'app', 'Gone.php');
    const error = await openInEditor({ path: missing }, { store, spawn: fakeSpawn() }).catch(
      (e: unknown) => e,
    );
    expect(error).toMatchObject({ code: 'NOT_FOUND' });
    expect((error as Error).message).toContain(missing);
    await expect(
      openInEditor({ path: 'app/User.php', projectId: 'nope' }, { store, spawn: fakeSpawn() }),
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
        await expect(openInEditor(input, { store, spawn, platform })).rejects.toMatchObject({
          code: 'INVALID_INPUT',
        });
        expect(fsCalls.count).toBe(0);
        expect(spawn.calls).toEqual([]);
      }
  });

  it.each([
    ['/net/attacker/a.php'],
    ['/NET/attacker/a.php'],
    ['/Network/Servers/attacker/a.php'],
    ['/private/../net/attacker/a.php'],
    ['/System/Volumes/Data/net/attacker/a.php'],
  ])('refuses the automounted %s on macOS before touching the file system', async (file) => {
    for (const input of [{ path: file }, { path: file, projectId }]) {
      const spawn = fakeSpawn();
      fsCalls.count = 0;
      await expect(openInEditor(input, { store, spawn, platform: 'darwin' })).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      });
      expect(fsCalls.count).toBe(0);
      expect(spawn.calls).toEqual([]);
    }
  });

  it('opens an absolute path inside the Project', async () => {
    const spawn = fakeSpawn();
    const file = path.join(root, 'app', 'User.php');
    await openInEditor({ path: file, projectId }, { store, spawn });
    expect(spawn.calls[0]?.args).toEqual(['-g', `${file}:1:1`]);
  });

  it('refuses an absolute path outside the Project with INVALID_INPUT', async () => {
    const file = path.join(dir, 'outside.php');
    writeFileSync(file, '');
    const spawn = fakeSpawn();
    await expect(openInEditor({ path: file, projectId }, { store, spawn })).rejects.toMatchObject({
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
      { store, spawn },
    ).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'INVALID_INPUT' });
    expect((error as Error).message).not.toContain(dir);
    expect(spawn.calls).toEqual([]);
  });

  it('opens a link that stays inside the Project', async ({ skip }) => {
    symlinkOrSkip(path.join(root, 'app', 'User.php'), path.join(root, 'app', 'Alias.php'), skip);
    const spawn = fakeSpawn();
    await openInEditor({ path: 'app/Alias.php', projectId }, { store, spawn });
    expect(spawn.calls[0]?.args).toEqual(['-g', `${path.join(root, 'app', 'Alias.php')}:1:1`]);
  });

  // A folder can bring its own workspace settings and tasks into the editor; only the Project's own folder opens.
  it.each([
    ['without a Project', () => ({ path: path.join(root, 'app') })],
    ['inside the Project', () => ({ path: 'app', projectId })],
    ['outside the Project, without one', () => ({ path: dir })],
  ])('refuses a folder %s with INVALID_INPUT naming it', async (_what, input) => {
    const spawn = fakeSpawn();
    const error = await openInEditor(input(), { store, spawn }).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'INVALID_INPUT' });
    expect((error as Error).message).toContain(path.resolve(root, input().path));
    expect(spawn.calls).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')('refuses a device without a Project', async () => {
    const spawn = fakeSpawn();
    await expect(openInEditor({ path: '/dev/null' }, { store, spawn })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    expect(spawn.calls).toEqual([]);
  });

  it("opens the Project's own folder (Home's Open in editor)", async () => {
    const spawn = fakeSpawn();
    await openInEditor({ path: root, projectId }, { store, spawn });
    expect(spawn.calls[0]?.args).toEqual(['-g', `${root}:1:1`]);
  });
});
