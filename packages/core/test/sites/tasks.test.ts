import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { copyEnvExample, isTaskAction, taskKeyOf, taskPlan, taskSummary } from '#core/applets/sites/tasks';
import { siteContext, type ContextDeps } from '#core/applets/sites/view';
import type { SiteRecord } from '#core/store/types';

// Local sites design §10.4 (SITES-13): the ladder's fixes. composer install and the lockfile's frozen install run as
// task processes with {brand}-built argv, the site's PHP and Node first on PATH; `.env` is created from `.env.example`
// only when there is none, never through a link, readable by the user only.

const posix = process.platform !== 'win32';
const PHP_DIR = '/opt/php/8.4/bin';
const PHP = {
  binary: `${PHP_DIR}/php`,
  version: '8.4.3',
  source: 'path',
  wrapper: null,
  usable: true,
} as const;
const NODE = {
  binary: process.execPath,
  version: process.versions.node,
  source: 'path',
  wrapper: null,
  usable: true,
} as const;

let dirs: string[] = [];
let savedPath: string | undefined;
let bin: string;

const temp = (prefix: string) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
};

/** An executable stand-in for a tool, first on PATH. */
function tool(name: string): string {
  const file = path.join(bin, posix ? name : `${name}.cmd`);
  writeFileSync(file, posix ? '#!/bin/sh\nexit 0\n' : '@exit /b 0\r\n');
  if (posix) chmodSync(file, 0o755);
  return file;
}

beforeEach(() => {
  savedPath = process.env['PATH'];
  bin = temp('suite-tasks-bin-');
  process.env['PATH'] = `${bin}${path.delimiter}${savedPath ?? ''}`;
});

afterEach(() => {
  process.env['PATH'] = savedPath;
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  dirs = [];
});

const deps: ContextDeps = {
  runtimes: () => Promise.resolve({ php: [PHP], node: [NODE] }),
  picked: () => Promise.resolve(null),
  recipe: (record) =>
    Promise.resolve({
      read: { state: 'noProject', section: null, error: null },
      key: { name: record.name, program: record.rootPath, branch: record.branch !== null },
    }),
  approval: () => 'notNeeded',
  platform: process.platform,
};

const record = (rootPath: string): SiteRecord => ({
  id: 's1',
  name: 'shop',
  slug: 'shop',
  rootPath,
  projectId: null,
  environmentKey: null,
  phpSetting: '',
  processes: {},
  branch: null,
  createdAt: '2026-10-23T10:00:00.000Z',
  updatedAt: '2026-10-23T10:00:00.000Z',
});

/** A Laravel folder with Vite, installed from `lockfile` (none: no lockfile). */
function laravel(lockfile: string | null = 'package-lock.json'): string {
  const root = temp('suite-tasks-site-');
  writeFileSync(path.join(root, 'artisan'), '');
  writeFileSync(
    path.join(root, 'composer.json'),
    JSON.stringify({ require: { 'laravel/framework': '^12.0' } }),
  );
  writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify({ scripts: { dev: 'vite' }, devDependencies: { vite: '^7.0.0' } }),
  );
  if (lockfile !== null) writeFileSync(path.join(root, lockfile), '');
  return root;
}

describe('the fix tasks', () => {
  it('maps each action to its task key', () => {
    expect(taskKeyOf('composerInstall')).toBe('task-vendor');
    expect(taskKeyOf('packagesInstall')).toBe('task-packages');
  });

  it('counts only its own actions as tasks, never a name an object inherits', () => {
    expect(isTaskAction('composerInstall')).toBe(true);
    expect(isTaskAction('packagesInstall')).toBe(true);
    expect(isTaskAction('copyEnvExample')).toBe(false);
    for (const inherited of ['toString', 'constructor', '__proto__', 'hasOwnProperty'])
      expect(isTaskAction(inherited as Parameters<typeof isTaskAction>[0]), inherited).toBe(false);
  });

  it('says in the box that an install runs the project’s own scripts', () => {
    expect(taskSummary('composerInstall', 'shop', null)).toBe(
      'Run composer install in shop. It also runs the scripts in the project’s composer.json.',
    );
    expect(taskSummary('packagesInstall', 'shop', 'pnpm')).toBe(
      'Install the packages of shop with pnpm install --frozen-lockfile. It also runs the install scripts of the project and its packages.',
    );
    expect(taskSummary('packagesInstall', 'shop', null)).toBe(
      'Install the packages of shop. It also runs the install scripts of the project and its packages.',
    );
  });

  // Composer runs with the site's own PHP (#911's note): a fake Composer, never run here, first on PATH.
  it('runs composer install --no-interaction with the site’s PHP, in the folder, the site’s PHP first on PATH', async () => {
    const composer = path.join(bin, 'composer');
    writeFileSync(composer, '#!/usr/bin/env php\n<?php // a stand-in for Composer\n');
    const root = laravel();
    const plan = taskPlan(await siteContext(record(root), deps), 'task-vendor', process.platform);
    expect(plan).toMatchObject({
      argv: [PHP.binary, composer, 'install', '--no-interaction'],
      cwd: root,
      env: {},
      preferredPort: null,
      readiness: 'spawned',
    });
    expect(plan.baseEnv['PATH']?.split(path.delimiter)[0]).toBe(PHP_DIR);
  });

  it('runs the lockfile’s frozen install with the site’s package manager', async () => {
    tool('npm');
    tool('pnpm');
    // The site's Node folder comes first on PATH, so its own npm may win over the stand-in.
    const program = (argv: readonly string[]) => path.basename(argv[0]!).replace(/\.cmd$/, '');
    const npmPlan = taskPlan(await siteContext(record(laravel()), deps), 'task-packages', process.platform);
    expect([program(npmPlan.argv), ...npmPlan.argv.slice(1)]).toEqual(['npm', 'ci']);
    const pnpmPlan = taskPlan(
      await siteContext(record(laravel('pnpm-lock.yaml')), deps),
      'task-packages',
      process.platform,
    );
    expect([program(pnpmPlan.argv), ...pnpmPlan.argv.slice(1)]).toEqual([
      'pnpm',
      'install',
      '--frozen-lockfile',
    ]);
    expect(pnpmPlan.baseEnv['PATH']?.split(path.delimiter)).toContain(path.dirname(process.execPath));
  });

  it('refuses a fix the site has nothing for', async () => {
    tool('npm');
    const unlocked = await siteContext(record(laravel(null)), deps);
    expect(() => taskPlan(unlocked, 'task-packages', process.platform)).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    const plain = temp('suite-tasks-plain-');
    const empty = await siteContext(record(plain), deps);
    expect(() => taskPlan(empty, 'task-vendor', process.platform)).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    expect(() => taskPlan(empty, 'task-packages', process.platform)).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    expect(() => taskPlan(empty, 'task-other', process.platform)).toThrow(
      expect.objectContaining({ code: 'NOT_FOUND' }),
    );
  });
});

describe('.env from .env.example', () => {
  it('copies it, readable by the user only', async () => {
    const root = temp('suite-env-');
    writeFileSync(path.join(root, '.env.example'), 'APP_NAME=shop\nAPP_KEY=\n', { mode: 0o644 });
    await copyEnvExample(root);
    expect(readFileSync(path.join(root, '.env'), 'utf8')).toBe('APP_NAME=shop\nAPP_KEY=\n');
    if (posix) expect(statSync(path.join(root, '.env')).mode & 0o777).toBe(0o600);
  });

  it('never overwrites a .env that is there', async () => {
    const root = temp('suite-env-');
    writeFileSync(path.join(root, '.env.example'), 'APP_NAME=example\n');
    writeFileSync(path.join(root, '.env'), 'APP_NAME=mine\n');
    await expect(copyEnvExample(root)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(readFileSync(path.join(root, '.env'), 'utf8')).toBe('APP_NAME=mine\n');
  });

  it.skipIf(!posix)('never writes through a .env link, dangling or not', async () => {
    const root = temp('suite-env-');
    const elsewhere = temp('suite-env-target-');
    writeFileSync(path.join(root, '.env.example'), 'APP_NAME=example\n');
    const target = path.join(elsewhere, 'authorized_keys');
    symlinkSync(target, path.join(root, '.env'));
    await expect(copyEnvExample(root)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(() => statSync(target)).toThrow();
    writeFileSync(target, 'ssh-ed25519 AAAA\n');
    await expect(copyEnvExample(root)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(readFileSync(target, 'utf8')).toBe('ssh-ed25519 AAAA\n');
  });

  it.skipIf(!posix)('never copies a .env.example that is a link out of the folder', async () => {
    const root = temp('suite-env-');
    const elsewhere = temp('suite-env-secret-');
    writeFileSync(path.join(elsewhere, 'id_ed25519'), 'PRIVATE KEY\n');
    symlinkSync(path.join(elsewhere, 'id_ed25519'), path.join(root, '.env.example'));
    await expect(copyEnvExample(root)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(() => statSync(path.join(root, '.env'))).toThrow();
  });

  it.skipIf(!posix)('refuses a .env.example that is a link, even to a file in the folder', async () => {
    // lstat refuses it on every system: Windows has no O_NOFOLLOW, so the read alone would follow it there.
    const root = temp('suite-env-');
    writeFileSync(path.join(root, 'example.txt'), 'APP_NAME=example\n');
    symlinkSync(path.join(root, 'example.txt'), path.join(root, '.env.example'));
    await expect(copyEnvExample(root)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      hint: 'A .env.example must be a regular file of at most 1 MB, not a link.',
    });
    expect(() => statSync(path.join(root, '.env'))).toThrow();
  });

  it('refuses a .env.example that is a folder', async () => {
    const root = temp('suite-env-');
    mkdirSync(path.join(root, '.env.example'));
    await expect(copyEnvExample(root)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('says there is nothing to copy without a .env.example', async () => {
    const root = temp('suite-env-');
    mkdirSync(path.join(root, 'public'));
    await expect(copyEnvExample(root)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });
});
