import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import Database from 'better-sqlite3';
import {
  DEFAULT_SAFETY_LADDER,
  SmokeRunSchema,
  SmokeTimelineDataSchema,
  type DeployProjectSection,
  type DeploySmokeCheck,
  type Settings,
  type SmokeRun,
} from '@suite/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { savedGrantsOf } from '#core/files';
import type { RuntimeConnectionManager } from '#core/runtime/connection-manager';
import type { SmokeCodeRequest, SmokeRunners } from '#core/smoke';
import { SECTION, useDeployCore, type DeployTestCore } from '../service/core';

// Deploy Phase 4 plan §3.1.2 and review focus 1 (DEPLOY-38, workflow 10): a deploy's smoke checks, through the core.
// SQL checks read the database linked to the environment on a read-only session, and anything but one read is refused
// before it is sent; code checks go through the smoke seam at code's readOnly level. Only the environment's current
// release runs, only once main approved the checks with the recipe; results keep no text; nothing rolls back.

const fake = vi.hoisted((): { runners: SmokeRunners; requests: SmokeCodeRequest[] } => ({
  runners: {},
  requests: [],
}));

vi.mock('#core/smoke', async (original) => ({
  ...(await original<typeof import('#core/smoke')>()),
  smokeRunners: () => fake.runners,
}));

const start = useDeployCore();

const USERS: DeploySmokeCheck = {
  id: 'users',
  name: 'Users table answers',
  kind: 'sql',
  sql: 'select count(*) from users',
  expect: { op: 'gt', value: 0 },
};
const ADMIN: DeploySmokeCheck = {
  id: 'admin',
  name: 'Admin exists',
  kind: 'sql',
  sql: "select email from users where role = 'admin'",
  expect: { op: 'eq', value: 'ada@example.com' },
};
const QUEUE: DeploySmokeCheck = {
  id: 'queue',
  name: 'Queue config',
  kind: 'code',
  code: "return config('queue.default');",
  expect: 'noException',
};

const withChecks = (checks: DeploySmokeCheck[], dev: Record<string, unknown> = {}): DeployProjectSection => ({
  ...SECTION,
  recipe: { ...SECTION.recipe, smoke: { checks } },
  environments: { ...SECTION.environments, dev: { ...SECTION.environments['dev']!, ...dev } },
});

let dbDir = '';
beforeEach(() => {
  dbDir = mkdtempSync(path.join(tmpdir(), 'suite-smoke-'));
  fake.requests = [];
  fake.runners = {
    code: {
      run: (request) => {
        fake.requests.push(request);
        return Promise.resolve({ kind: 'value', valueType: 'string', value: null, truthy: true });
      },
    },
  };
});
afterEach(() => rmSync(dbDir, { recursive: true, force: true }));

/** The environment's database: a users table with one admin, as a SQLite connection linked to dev. */
async function linkDatabase(t: DeployTestCore, projectId: string): Promise<string> {
  const file = path.join(dbDir, 'app.sqlite');
  const db = new Database(file);
  db.exec(
    "create table users (id integer primary key, email text, role text, password text); insert into users (email, role, password) values ('ada@example.com', 'admin', 'hunter2-secret')",
  );
  db.close();
  await savedGrantsOf(t.core.services).grant('database', [file]);
  const saved = await t.client.connections.save({
    draft: {
      name: 'shop-dev',
      engine: 'sqlite',
      groupId: null,
      color: null,
      environment: 'development',
      safeMode: 'off',
      host: null,
      port: null,
      socketPath: null,
      database: null,
      user: null,
      file,
      ssl: { mode: 'disable', caFile: null, certFile: null, keyFile: null },
      ssh: null,
      options: {},
      secretPolicy: {},
    },
  });
  await t.client.projects.link({
    projectId,
    environmentKey: 'dev',
    applet: 'database',
    kind: 'connection',
    targetId: saved.id,
  });
  return file;
}

/** A Project whose recipe lists `checks`, approved, with its database linked, deployed to dev once. */
async function deployed(t: DeployTestCore, section: DeployProjectSection, database = true) {
  const { projectId, serverId } = await t.project({ deploy: section });
  const dev = { projectId, environmentKey: 'dev' };
  await t.client.deploy.recipe.approve(dev);
  const file = database ? await linkDatabase(t, projectId) : null;
  const { deployId } = await t.client.deploy.start(dev);
  await t.reach(deployId, 'succeeded');
  return { projectId, serverId, dev, deployId, file };
}

/** The environment's stored runs, once there are `count` and none is running. */
async function storedRuns(t: DeployTestCore, projectId: string, count: number) {
  for (let n = 0; ; n++) {
    const runs = t.store.deploySmokeRuns.list(projectId, 'dev', 10);
    if (runs.length >= count && runs[0]?.state !== 'running') return runs;
    if (n > 500) throw new Error(`No ${count} smoke runs after the deploys`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** The run once it has finished. */
async function settled(t: DeployTestCore, smokeRunId: string, timeoutMs = 5000): Promise<SmokeRun> {
  const started = Date.now();
  for (;;) {
    const run = await t.client.deploy.smoke.get({ smokeRunId });
    if (run.state !== 'running') return run;
    if (Date.now() - started > timeoutMs) throw new Error(`Smoke run ${smokeRunId} is still running`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const usersIn = (file: string) => {
  const db = new Database(file, { readonly: true });
  try {
    return db.prepare('select email, role from users').all();
  } finally {
    db.close();
  }
};

describe('deploy.smoke.run', () => {
  it('runs each check, keeping counts, numbers and booleans, never text, and rolls nothing back', async () => {
    const t = start();
    const { projectId, deployId, dev } = await deployed(t, withChecks([USERS, ADMIN, QUEUE]));
    const changed: string[] = [];
    t.client.on('deploy.smoke.changed', ({ run }) => changed.push(run.state));

    const { smokeRunId } = await t.client.deploy.smoke.run({ deployId });
    const run = await settled(t, smokeRunId);

    expect(SmokeRunSchema.parse(run)).toMatchObject({
      deployId,
      projectId,
      environmentKey: 'dev',
      trigger: 'user',
      state: 'passed',
      passed: 3,
      failed: 0,
      errors: 0,
      skipped: 0,
    });
    expect(run.checks).toEqual([
      expect.objectContaining({ id: 'users', status: 'passed', rows: 1, value: 1, matched: true }),
      // The email matched the expected text, but text is never kept.
      expect.objectContaining({ id: 'admin', status: 'passed', rows: 1, value: null, matched: true }),
      expect.objectContaining({ id: 'queue', status: 'passed', valueType: 'string', value: null }),
    ]);
    expect(changed[0]).toBe('running');
    expect(changed.at(-1)).toBe('passed');
    expect(JSON.stringify(t.store.deploySmokeRuns.get(smokeRunId))).not.toContain('ada@example.com');

    // The code check ran on the deploy's Server, in its current release, within the check's 30 s.
    expect(fake.requests).toMatchObject([
      { code: QUEUE.code, path: '/var/www/app-dev/current', timeoutSeconds: 30 },
    ]);

    const { events } = await t.client.timeline.list({ projectId, filter: { applet: 'deploy' } });
    const entry = events.find((e) => e.kind === 'smoke');
    expect(entry).toMatchObject({ outcome: 'ok', targetRef: smokeRunId });
    expect(SmokeTimelineDataSchema.parse(entry?.data)).toEqual({
      smokeRunId,
      deployId,
      trigger: 'user',
      outcome: 'passed',
      passed: 3,
      failed: 0,
      errors: 0,
      skipped: 0,
      failedIds: [],
    });
    expect(entry?.link).toContain('deploy/runSmokeChecks');
    expect(await t.client.deploy.smoke.list(dev)).toMatchObject({ runs: [{ smokeRunId, state: 'passed' }] });
  });

  it('refuses a SQL write, a call and a lock before anything reaches the database (review focus 1)', async () => {
    const t = start();
    const writes: DeploySmokeCheck[] = [
      { ...USERS, id: 'update', sql: "update users set role = 'guest'", expect: 'rows' },
      { ...USERS, id: 'call', sql: 'call refund(1)', expect: 'rows' },
      { ...USERS, id: 'lock', sql: 'select * from users for update', expect: 'rows' },
      { ...USERS, id: 'two', sql: "select 1; delete from users where role = 'admin'", expect: 'rows' },
    ];
    const { deployId, file } = await deployed(t, withChecks(writes));
    const run = await settled(t, (await t.client.deploy.smoke.run({ deployId })).smokeRunId);
    expect(run.checks.map((c) => [c.id, c.status, c.reason])).toEqual([
      ['update', 'error', 'refusedWrite'],
      ['call', 'error', 'refusedWrite'],
      ['lock', 'error', 'refusedWrite'],
      ['two', 'error', 'refusedWrite'],
    ]);
    // Refused before it was sent: no engine's error code, and the table as it was.
    expect(run.checks.every((c) => c.kind === 'sql' && c.errorCode === null && c.rows === null)).toBe(true);
    expect(usersIn(file!)).toEqual([{ email: 'ada@example.com', role: 'admin' }]);
    expect(run).toMatchObject({ state: 'error', errors: 4 });
  });

  // WP 5.6 (§2.11): Amazon Redshift has no read-only session (readOnlyStatements is null), so its checks fail closed.
  it('gives readOnlyUnavailable for a check on an Amazon Redshift database, before anything connects', async () => {
    const t = start();
    const { deployId } = await deployed(t, withChecks([USERS]));
    const linked = t.store.connections.list().find((c) => c.name === 'shop-dev')!;
    t.store.connections.save({
      ...linked,
      engine: 'redshift',
      file: null,
      host: 'warehouse.example.test',
      port: 5439,
    });
    const run = await settled(t, (await t.client.deploy.smoke.run({ deployId })).smokeRunId);
    expect(run.checks.map((c) => [c.id, c.status, c.reason])).toEqual([
      ['users', 'error', 'readOnlyUnavailable'],
    ]);
    expect(run.checks[0]).toMatchObject({ errorCode: null, rows: null });
  });

  it('reports a code check the loader stopped from writing as refusedWrite (review focus 1)', async () => {
    const t = start();
    fake.runners = {
      code: {
        run: () => Promise.resolve({ kind: 'error', reason: 'refusedWrite', exception: 'RuntimeException' }),
      },
    };
    const save = { ...QUEUE, id: 'save', code: "App\\Models\\User::first()->update(['role' => 'x']);" };
    const { deployId } = await deployed(t, withChecks([save]), false);
    const run = await settled(t, (await t.client.deploy.smoke.run({ deployId })).smokeRunId);
    expect(run.checks).toEqual([
      expect.objectContaining({
        id: 'save',
        status: 'error',
        reason: 'refusedWrite',
        exception: 'RuntimeException',
      }),
    ]);
  });

  it('fails a check whose expectation isn’t met, keeps going, and notifies with names only; the deploy stays', async () => {
    const t = start();
    fake.runners = {
      code: {
        run: () => Promise.resolve({ kind: 'exception', exception: 'Illuminate\\Database\\QueryException' }),
      },
    };
    const none = { ...USERS, id: 'none', name: 'No users', expect: 'noRows' as const };
    const { deployId, projectId } = await deployed(t, withChecks([none, QUEUE, USERS]));
    const run = await settled(t, (await t.client.deploy.smoke.run({ deployId })).smokeRunId);
    expect(run).toMatchObject({ state: 'failed', passed: 1, failed: 2 });
    expect(run.checks[1]).toMatchObject({
      status: 'failed',
      exception: 'Illuminate\\Database\\QueryException',
    });

    const notes = (await t.client.notifications.list()).filter((n) => n.title.includes('Smoke checks'));
    expect(notes.map((n) => [n.level, n.title, n.body])).toEqual([
      ['error', 'Smoke checks failed on shop · Dev', '2 of 3 failed: No users, Queue config'],
    ]);
    // Nothing rolled back: the deploy is still the live, succeeded one, and no other run started.
    expect(await t.client.deploy.runs.get({ deployId })).toMatchObject({ state: 'succeeded', live: true });
    expect((await t.client.deploy.runs.list({ projectId })).runs).toHaveLength(1);
    const { events } = await t.client.timeline.list({ projectId, filter: { applet: 'deploy' } });
    expect(SmokeTimelineDataSchema.parse(events.find((e) => e.kind === 'smoke')?.data).failedIds).toEqual([
      'none',
      'queue',
    ]);
  });

  it('keeps no text of a failed statement: its code only, never the message (redaction)', async () => {
    const t = start();
    const broken = {
      ...USERS,
      id: 'broken',
      sql: "select password from members where password = 'hunter2-secret'",
    };
    const { deployId } = await deployed(t, withChecks([broken]));
    const run = await settled(t, (await t.client.deploy.smoke.run({ deployId })).smokeRunId);
    expect(run.checks[0]).toMatchObject({ status: 'error', reason: 'failed', rows: null, value: null });
    expect(run.checks[0]?.kind === 'sql' && run.checks[0].errorCode).toMatch(/^[A-Za-z0-9_.-]+$/);
    const stored = JSON.stringify(t.store.deploySmokeRuns.get(run.smokeRunId));
    expect(stored).not.toContain('members');
    expect(stored).not.toContain('hunter2');
  });

  it('errors SQL checks with no linked database, and skips code checks when no runner is there', async () => {
    const t = start();
    fake.runners = {};
    const { deployId } = await deployed(t, withChecks([USERS, QUEUE]), false);
    const run = await settled(t, (await t.client.deploy.smoke.run({ deployId })).smokeRunId);
    expect(run.checks.map((c) => [c.id, c.status, c.reason])).toEqual([
      ['users', 'error', 'notLinked'],
      ['queue', 'skipped', 'codeUnavailable'],
    ]);
    expect(run).toMatchObject({ state: 'error', errors: 1, skipped: 1 });
  });

  it('runs only once main approved the checks with the recipe (recipeNotApproved)', async () => {
    const t = start();
    const { deployId, projectId } = await deployed(t, withChecks([USERS]));
    const changed = { ...USERS, sql: 'select count(*) from users where 1 = 1' };
    await t.client.deploy.recipe.save({ projectId, section: withChecks([changed]) });
    await expect(t.client.deploy.smoke.run({ deployId })).rejects.toMatchObject({
      code: 'DEPLOY_TARGET_INVALID',
      data: { reason: 'recipeNotApproved' },
    });
    expect(t.store.deploySmokeRuns.list(projectId, 'dev', 10)).toEqual([]);
  });

  it('runs only for the environment’s current release (notCurrent), and only a recipe with checks', async () => {
    const t = start();
    const { deployId: first, dev, projectId } = await deployed(t, withChecks([USERS]));
    const { deployId: second } = await t.client.deploy.start(dev);
    await t.reach(second, 'succeeded');
    await expect(t.client.deploy.smoke.run({ deployId: first })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'notCurrent' },
    });
    await t.client.deploy.recipe.save({ projectId, section: SECTION });
    await t.client.deploy.recipe.approve(dev);
    await expect(t.client.deploy.smoke.run({ deployId: second })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'noSmokeChecks' },
    });
  });

  it('runs only on the deploy’s own Server and path, and never while another deploy runs (review of #404)', async () => {
    const t = start();
    const { deployId, dev, projectId } = await deployed(t, withChecks([USERS]));
    // Another path for dev: the deploy's release isn't the one the recipe now deploys.
    await t.client.deploy.recipe.save({
      projectId,
      section: withChecks([USERS], { path: '/var/www/elsewhere' }),
    });
    await t.client.deploy.recipe.approve(dev);
    await expect(t.client.deploy.smoke.run({ deployId })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'notCurrent' },
    });
    await t.client.deploy.recipe.save({ projectId, section: withChecks([USERS]) });
    await t.client.deploy.recipe.approve(dev);
    // A deploy waiting for approval is in progress: its release may switch at any moment.
    const { deployId: next } = await t.client.deploy.start(dev);
    await t.reach(next, 'awaitingApproval');
    await expect(t.client.deploy.smoke.run({ deployId })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'notCurrent' },
    });
  });

  it('refuses code checks where the environment’s execute rung is block (review of #404)', async () => {
    const t = start();
    const ladder = structuredClone(DEFAULT_SAFETY_LADDER) as Settings['safety.ladder'];
    ladder.development = { ...ladder.development, execute: 'block' };
    await t.client.settings.set({ key: 'safety.ladder', value: ladder });
    const { deployId } = await deployed(t, withChecks([QUEUE, USERS]));
    const run = await settled(t, (await t.client.deploy.smoke.run({ deployId })).smokeRunId);
    expect(run.checks.map((c) => [c.id, c.status, c.reason])).toEqual([
      ['queue', 'error', 'refusedWrite'],
      ['users', 'passed', null],
    ]);
    expect(fake.requests).toEqual([]);
  });

  it('makes the session read-only in the same slot as the check, so a reconnect between them can’t lose it', async () => {
    const t = start();
    const { deployId } = await deployed(t, withChecks([USERS]));
    const connections = t.core.services.connections as RuntimeConnectionManager;
    const session = connections.session.bind(connections);
    const used: string[] = [];
    vi.spyOn(connections, 'session').mockImplementation(async (connectionId, key, opts) => {
      const opened = await session(connectionId, key, opts);
      if (!key.startsWith('job:smoke:')) return opened;
      return new Proxy(opened, {
        get(target, name, receiver) {
          if (name === 'execute' || name === 'exclusive') used.push(name);
          return Reflect.get(target, name, receiver) as unknown;
        },
      });
    });
    const { smokeRunId } = await t.client.deploy.smoke.run({ deployId });
    expect(await settled(t, smokeRunId)).toMatchObject({
      state: 'passed',
      checks: [{ id: 'users', rows: 1, value: 1, matched: true }],
    });
    // The read-only switch and the statement share one exclusive call (review of #404's follow-ups).
    expect(used).toEqual(['exclusive']);
  });

  it('errors a code check notCurrent when the Server’s live release isn’t the deploy’s (review of #404, #415)', async () => {
    const t = start();
    const { deployId, serverId } = await deployed(t, withChecks([USERS, QUEUE]));
    const folder = t.server.folder(serverId, '/var/www/app-dev');
    const live = folder.current;
    // Another machine switched `current` to another release.
    folder.current = '20261028-120000-abcdef0';
    const refused = await settled(t, (await t.client.deploy.smoke.run({ deployId })).smokeRunId);
    expect(refused.checks.map((c) => [c.id, c.status, c.reason])).toEqual([
      ['users', 'passed', null],
      ['queue', 'error', 'notCurrent'],
    ]);
    expect(refused.state).toBe('error');
    expect(fake.requests).toEqual([]);
    folder.current = live;
    const { smokeRunId } = await t.client.deploy.smoke.run({ deployId });
    expect((await settled(t, smokeRunId)).state).toBe('passed');
    expect(fake.requests).toHaveLength(1);
  });

  it('reads `current` again before each code check, so a switch during the run stops the next one (#415)', async () => {
    const t = start();
    const CACHE: DeploySmokeCheck = { ...QUEUE, id: 'cache', name: 'Cache config' };
    const { deployId, serverId } = await deployed(t, withChecks([QUEUE, CACHE]));
    const folder = t.server.folder(serverId, '/var/www/app-dev');
    fake.runners = {
      code: {
        run: (request) => {
          fake.requests.push(request);
          // Another machine deploys while the first check runs.
          folder.current = '20261028-120000-abcdef0';
          return Promise.resolve({ kind: 'value', valueType: 'string', value: null, truthy: true });
        },
      },
    };
    const run = await settled(t, (await t.client.deploy.smoke.run({ deployId })).smokeRunId);
    expect(run.checks.map((c) => [c.id, c.status, c.reason])).toEqual([
      ['queue', 'passed', null],
      ['cache', 'error', 'notCurrent'],
    ]);
    expect(fake.requests).toHaveLength(1);
  });

  it('reads nothing on the Server for a recipe of SQL checks alone', async () => {
    const t = start();
    const { deployId, serverId } = await deployed(t, withChecks([USERS]));
    t.server.folder(serverId, '/var/www/app-dev').current = '20261028-120000-abcdef0';
    const { smokeRunId } = await t.client.deploy.smoke.run({ deployId });
    expect((await settled(t, smokeRunId)).state).toBe('passed');
  });

  it('knows no deploy or run it didn’t make', async () => {
    const t = start();
    await expect(t.client.deploy.smoke.run({ deployId: 'dep_nope' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(t.client.deploy.smoke.get({ smokeRunId: 'smoke_nope' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
});

describe('after a deploy', () => {
  it('runs the checks once a deploy succeeds when the environment asks, and never fails the deploy', async () => {
    const t = start();
    fake.runners = {
      code: { run: () => Promise.resolve({ kind: 'exception', exception: 'RuntimeException' }) },
    };
    const { deployId, projectId } = await deployed(t, withChecks([QUEUE], { smokeAfterDeploy: true }));
    let runs = t.store.deploySmokeRuns.list(projectId, 'dev', 10);
    for (let n = 0; runs.length === 0 || runs[0]?.state === 'running'; n++) {
      if (n > 500) throw new Error('No smoke run after the deploy');
      await new Promise((resolve) => setTimeout(resolve, 5));
      runs = t.store.deploySmokeRuns.list(projectId, 'dev', 10);
    }
    expect(runs).toMatchObject([{ deployId, trigger: 'afterDeploy', state: 'failed' }]);
    expect(await t.client.deploy.runs.get({ deployId })).toMatchObject({ state: 'succeeded' });
  });

  it('closes the database connection a run after a deploy opened, and leaves one the window had open', async () => {
    const t = start();
    const { projectId, dev } = await deployed(t, withChecks([USERS], { smokeAfterDeploy: true }));
    expect(await storedRuns(t, projectId, 1)).toMatchObject([{ trigger: 'afterDeploy', state: 'passed' }]);
    const [connection] = t.store.connections.list();
    const connectionId = connection!.id;
    expect(t.core.services.connections.info(connectionId)).toBeNull();
    // Open in the window before the next deploy: the run leaves it open.
    await t.client.connections.open({ id: connectionId });
    const { deployId } = await t.client.deploy.start(dev);
    await t.reach(deployId, 'succeeded');
    expect(await storedRuns(t, projectId, 2)).toMatchObject([
      { deployId, trigger: 'afterDeploy', state: 'passed' },
      {},
    ]);
    expect(t.core.services.connections.info(connectionId)).not.toBeNull();
  });

  it('runs nothing after a deploy when the environment doesn’t ask', async () => {
    const t = start();
    const { projectId } = await deployed(t, withChecks([QUEUE]), false);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(t.store.deploySmokeRuns.list(projectId, 'dev', 10)).toEqual([]);
    expect(fake.requests).toEqual([]);
  });
});
