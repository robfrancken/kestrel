import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { DEPLOY_CHECK_IDS, DEPLOY_LOG_CHUNK_MAX_BYTES, suiteError } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { checksScript, inspectTarget, lockView } from '#core/applets/deploy/inspect';
import { framedLines } from '#core/applets/deploy/remote';
import { deployMetaDir, deployRunDir } from '#core/applets/deploy/runner/layout';
import type { ServerDeployState } from '#core/applets/deploy/runner/types';
import { readLog, releasesView } from '#core/applets/deploy/server';
import type { UsableTarget } from '#core/applets/deploy/targets';
import { LOCAL_ENV, localSession } from '../local-shell';
import { SECTION } from './core';

// The deploy service's own commands on a Server (deploy applet design §3.8): the read-only checks and the log read,
// run with the local bash in place of the server's (skipped on Windows), and what the metadata folder's read becomes.

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function folder(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'suite-deploy-server-'));
  dirs.push(dir);
  return dir;
}

const target = (deployPath: string, patch: Partial<UsableTarget['recipe']> = {}): UsableTarget => ({
  project: { id: 'p1', name: 'shop' } as UsableTarget['project'],
  environment: { key: 'staging', name: 'Staging', tag: 'staging' },
  settings: { path: deployPath },
  server: { id: 's1', name: 'web-1' },
  servers: [{ id: 's1', name: 'web-1' }],
  recipe: {
    ...SECTION.recipe,
    repository: path.join(deployPath, 'no-such-repo.git'),
    php: null,
    migrate: SECTION.recipe.migrate ?? null,
    ...patch,
  },
  branch: 'main',
  label: `web-1:${deployPath}`,
});

const unix = process.platform !== 'win32';

/** The checks with the local bash, over a metadata folder that holds nothing unless `state` says so. */
const inspect = (t: UsableTarget, state: Partial<ServerDeployState> = {}) =>
  inspectTarget(t, {
    open: () => Promise.resolve(localSession()),
    read: () =>
      Promise.resolve({ current: null, releases: [], history: [], lock: null, otherLock: null, ...state }),
    now: () => Date.parse('2026-10-20T10:01:00.000Z'),
  });

describe.skipIf(!unix)('the checks probe, with the local bash', () => {
  it('reports a fact for every check it runs, reading nothing it shouldn’t', () => {
    const root = folder();
    const deployPath = path.join(root, 'var', 'www', 'shop');
    const marker = 'f'.repeat(32);
    const output = execFileSync('bash', ['-c', checksScript(target(deployPath), marker)], {
      encoding: 'utf8',
      env: LOCAL_ENV,
    });
    const facts = new Map(
      framedLines(output, marker).map(([id = '', code = '', text = '']) => [id, [code, text]]),
    );
    expect([...facts.keys()]).toEqual([
      'bash',
      'git',
      'repository',
      'path',
      'layout',
      'env',
      'php',
      'composer',
      'curl',
      'disk',
    ]);
    expect(facts.get('path')?.[0]).toBe('missing');
    expect(facts.get('layout')?.[0]).toBe('fresh');
    expect(facts.get('env')?.[0]).toBe('missing');
    expect(Number(facts.get('disk')?.[1])).toBeGreaterThan(0);

    mkdirSync(path.join(deployPath, 'current'), { recursive: true });
    const again = execFileSync('bash', ['-c', checksScript(target(deployPath), marker)], {
      encoding: 'utf8',
      env: LOCAL_ENV,
    });
    expect(framedLines(again, marker).find(([id]) => id === 'layout')?.[1]).toBe('realcurrent');
  });

  it('asks the script strategy for a git checkout, whose .git keeps the metadata folder', async () => {
    const deployPath = path.join(folder(), 'app');
    const scripted = target(deployPath, { strategy: 'script', steps: ['git pull --ff-only'] });
    const marker = 'f'.repeat(32);
    const layout = () =>
      framedLines(
        execFileSync('bash', ['-c', checksScript(scripted, marker)], { encoding: 'utf8', env: LOCAL_ENV }),
        marker,
      ).find(([id]) => id === 'layout')?.[1];
    expect(layout()).toBe('nocheckout');
    mkdirSync(deployPath);
    expect(layout()).toBe('nogit');
    const checks = await inspect(scripted);
    expect(checks.find((c) => c.id === 'layout')).toMatchObject({
      status: 'fail',
      detail: `${deployPath} is not a git checkout`,
    });
    // A linked worktree's or a submodule's .git is a file: the metadata folder can't go in it.
    writeFileSync(path.join(deployPath, '.git'), 'gitdir: /elsewhere\n');
    expect(layout()).toBe('nogit');
    rmSync(path.join(deployPath, '.git'));
    mkdirSync(path.join(deployPath, '.git'));
    expect(layout()).toBe('checkout');
  });

  it('refuses a .git that is a link, which could lead the metadata folder anywhere', async () => {
    const root = folder();
    const deployPath = path.join(root, 'app');
    mkdirSync(deployPath);
    mkdirSync(path.join(root, 'elsewhere'));
    symlinkSync(path.join(root, 'elsewhere'), path.join(deployPath, '.git'));
    const scripted = target(deployPath, { strategy: 'script', steps: ['git pull --ff-only'] });
    const marker = 'f'.repeat(32);
    const fact = framedLines(
      execFileSync('bash', ['-c', checksScript(scripted, marker)], { encoding: 'utf8', env: LOCAL_ENV }),
      marker,
    ).find(([id]) => id === 'layout');
    expect(fact?.[1]).toBe('gitlink');
    expect((await inspect(scripted)).find((c) => c.id === 'layout')).toMatchObject({
      status: 'fail',
      detail: `${deployPath}/.git is a symbolic link`,
    });
  });

  it('refuses a folder inside a bigger clone, naming the clone’s top folder', async () => {
    const top = path.join(folder(), 'mono');
    const deployPath = path.join(top, 'apps', 'api');
    mkdirSync(deployPath, { recursive: true });
    execFileSync('git', ['init', '-q', '--', top]);
    const scripted = target(deployPath, { strategy: 'script', steps: ['git pull --ff-only'] });
    const marker = 'f'.repeat(32);
    const fact = framedLines(
      execFileSync('bash', ['-c', checksScript(scripted, marker)], { encoding: 'utf8', env: LOCAL_ENV }),
      marker,
    ).find(([id]) => id === 'layout');
    expect(fact?.slice(1)).toEqual(['subfolder', realpathSync(top)]);
    expect((await inspect(scripted)).find((c) => c.id === 'layout')).toMatchObject({
      status: 'fail',
      detail: `${deployPath} is inside the git clone at ${realpathSync(top)}`,
    });
  });

  it('warns about the lock, runs and history an earlier version left in a script’s working tree', async () => {
    const deployPath = path.join(folder(), 'app');
    mkdirSync(path.join(deployPath, '.git'), { recursive: true });
    const scripted = target(deployPath, { strategy: 'script', steps: ['git pull --ff-only'] });
    expect((await inspect(scripted)).find((c) => c.id === 'layout')).toMatchObject({
      status: 'ok',
      detail: `${deployPath} is the checkout the steps run in`,
    });
    // Before #173 the script strategy kept them in the path's own metadata folder, beside the project file.
    const old = deployMetaDir(deployPath, 'releases');
    mkdirSync(path.join(old, 'runs', 'dep_1'), { recursive: true });
    writeFileSync(path.join(old, 'history.jsonl'), '{}\n');
    writeFileSync(path.join(old, 'project.json'), '{}\n');
    const layout = (await inspect(scripted)).find((c) => c.id === 'layout');
    expect(layout).toMatchObject({
      status: 'warn',
      detail: `${deployPath} is the checkout the steps run in, but ${old} still holds runs, history.jsonl from an earlier version`,
    });
    expect(layout?.hint).toContain(`remove them from ${old}`);
  });

  it('shows the other strategy’s lock on the path, which this strategy never breaks', async () => {
    const deployPath = path.join(folder(), 'app');
    mkdirSync(path.join(deployPath, '.git'), { recursive: true });
    const scripted = target(deployPath, { strategy: 'script', steps: ['git pull --ff-only'] });
    const held = {
      deployId: 'dep_1',
      by: 'Ana',
      state: 'activating' as const,
      since: '2026-10-20T10:00:00.000Z',
      pid: 7,
      alive: true,
      releaseId: null,
    };
    const lockCheck = async (alive: boolean) =>
      (await inspect(scripted, { otherLock: { ...held, alive } })).find((c) => c.id === 'lock');
    const where = `${deployMetaDir(deployPath, 'releases')}/lock`;
    const live = await lockCheck(true);
    expect(live).toMatchObject({
      status: 'warn',
      detail: `Held by Ana: activating since 2026-10-20T10:00:00.000Z, in ${where}`,
    });
    expect(live?.lock).toBeUndefined();
    expect(live?.hint).toContain('Wait for that deploy to finish');
    const dead = await lockCheck(false);
    expect(dead?.lock).toBeUndefined();
    expect(dead?.hint).toContain(`remove ${where}`);
  });

  it('turns the facts and the metadata folder into every check, in order', async () => {
    const deployPath = path.join(folder(), 'app');
    mkdirSync(path.join(deployPath, 'releases', '20261020-104212-aaaaaaa'), { recursive: true });
    mkdirSync(path.join(deployPath, 'shared'), { recursive: true });
    writeFileSync(path.join(deployPath, 'shared', '.env'), 'DB_PASSWORD=never-read\n');
    const checks = await inspectTarget(target(deployPath), {
      open: () => Promise.resolve(localSession()),
      read: () =>
        Promise.resolve({
          current: '20261020-104212-aaaaaaa',
          releases: [],
          history: [],
          lock: {
            deployId: 'dep_1',
            by: 'Ana',
            state: 'prepared',
            since: '2026-10-20T10:00:00.000Z',
            pid: 7,
            alive: true,
            releaseId: null,
          },
          otherLock: null,
        }),
      now: () => Date.parse('2026-10-20T10:31:00.000Z'),
    });
    expect(checks.map((c) => c.id)).toEqual([...DEPLOY_CHECK_IDS]);
    const byId = Object.fromEntries(checks.map((c) => [c.id, c]));
    expect(byId['ssh']).toMatchObject({ status: 'ok' });
    expect(byId['layout']).toMatchObject({
      status: 'ok',
      detail: 'releases/, shared/ and current (1 releases)',
    });
    expect(byId['env']).toMatchObject({ status: 'ok', detail: 'shared/.env exists' });
    expect(byId['repository']).toMatchObject({ status: 'fail' });
    expect(byId['lock']).toMatchObject({ status: 'warn', lock: { deployId: 'dep_1', breakable: true } });
    expect(byId['current']).toMatchObject({
      status: 'ok',
      detail: 'current → releases/20261020-104212-aaaaaaa',
    });
    expect(JSON.stringify(checks)).not.toContain('never-read');
  });
});

describe('inspectTarget', () => {
  it('fails `ssh` and checks nothing else when the Server can’t be reached; a cancel rejects', async () => {
    const deps = {
      read: () => Promise.reject(new Error('unused')),
      now: () => Date.now(),
    };
    const checks = await inspectTarget(target('/var/www/shop'), {
      ...deps,
      open: () => Promise.reject(suiteError('SSH_AUTH_FAILED', 'Authentication failed for deploy@web-1')),
    });
    expect(checks[0]).toMatchObject({
      id: 'ssh',
      status: 'fail',
      detail: 'Authentication failed for deploy@web-1',
    });
    expect(
      checks.slice(1).every((c) => c.status === 'warn' && c.detail === 'Not checked: no SSH connection'),
    ).toBe(true);
    await expect(
      inspectTarget(target('/var/www/shop'), {
        ...deps,
        open: () => Promise.reject(suiteError('CANCELLED', 'x')),
      }),
    ).rejects.toMatchObject({ code: 'CANCELLED' });
  });

  it('calls a lock breakable once its process is gone, but a prepared deploy only once 30 minutes old', () => {
    const lock = {
      deployId: 'dep_1',
      by: 'Ana',
      state: 'prepared' as const,
      since: '2026-10-20T10:00:00.000Z',
      pid: 7,
      alive: true,
      releaseId: null,
    };
    const at = (minutes: number) => Date.parse('2026-10-20T10:00:00.000Z') + minutes * 60_000;
    expect(lockView(lock, at(29), 30).breakable).toBe(false);
    expect(lockView(lock, at(30), 30).breakable).toBe(true);
    // The runner writes prepare's own PID, which exits once the plan is ready: a prepared lock's process is always gone.
    expect(lockView({ ...lock, alive: false }, at(29), 30).breakable).toBe(false);
    expect(lockView({ ...lock, alive: false }, at(30), 30).breakable).toBe(true);
    expect(lockView({ ...lock, state: 'activating' }, at(90), 30).breakable).toBe(false);
    expect(lockView({ ...lock, state: 'activating', alive: false }, at(1), 30).breakable).toBe(true);
  });

  it('keeps a lock waiting at the barrier unbreakable for the stage’s timeout (deploy Phase 2 plan §3.7)', () => {
    // Its preswitch ended ok, so its process is gone, and the run waits for every other Server's preswitch.
    const lock = {
      deployId: 'dep_1',
      by: 'Ana',
      state: 'activating' as const,
      since: '2026-10-20T10:00:00.000Z',
      pid: 7,
      alive: false,
      releaseId: null,
      waiting: true,
    };
    const at = (minutes: number) => Date.parse('2026-10-20T10:00:00.000Z') + minutes * 60_000;
    expect(lockView(lock, at(44), 45).breakable).toBe(false);
    expect(lockView(lock, at(45), 45).breakable).toBe(true);
    expect(lockView({ ...lock, waiting: false }, at(1), 45).breakable).toBe(true);
  });
});

describe.skipIf(!unix)('readLog, with the local shell', () => {
  it('reads from a byte offset, ending each chunk on a whole character', async () => {
    const deployPath = folder();
    const runDir = deployRunDir(deployPath, 'releases', 'dep_1');
    mkdirSync(runDir, { recursive: true });
    const head = 'a'.repeat(DEPLOY_LOG_CHUNK_MAX_BYTES - 1);
    writeFileSync(path.join(runDir, 'log'), `${head}é tail\n`);
    const first = await readLog(localSession(), runDir, 0, true);
    expect(first).toEqual({ text: head, nextOffset: head.length, complete: false });
    const second = await readLog(localSession(), runDir, first.nextOffset, true);
    expect(second).toEqual({ text: 'é tail\n', nextOffset: head.length + 8, complete: true });
    expect(await readLog(localSession(), runDir, second.nextOffset, false)).toEqual({
      text: '',
      nextOffset: second.nextOffset,
      complete: false,
    });
    expect(await readLog(localSession(), deployRunDir(deployPath, 'releases', 'dep_none'), 0, true)).toEqual({
      text: '',
      nextOffset: 0,
      complete: true,
    });
  });
});

describe('releasesView', () => {
  it('marks the live release and bounds what the server listed', () => {
    const release = (releaseId: string) => ({
      releaseId,
      sha: null,
      branch: null,
      deployId: null,
      by: null,
      preparedAt: null,
      activatedAt: null,
      migrationsRan: 0,
    });
    const view = releasesView({
      current: 'b',
      releases: [release('b'), release('a')],
      lock: null,
      otherLock: null,
      history: [],
    });
    expect(view.releases).toEqual({
      items: [
        { ...release('b'), current: true },
        { ...release('a'), current: false },
      ],
      truncated: false,
    });
    expect(view.history).toEqual({ items: [], truncated: false });
  });
});
