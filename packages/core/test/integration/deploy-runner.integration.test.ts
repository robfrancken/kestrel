import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

import type { EgressPurpose } from '@suite/contracts';
import { createEgressGate, memoryLedgerSink } from '@suite/egress';
import { fingerprintSha256, openSshSession, type ResolvedSshHop, type SshSession } from '@suite/ssh';
import { afterAll, describe, expect, it } from 'vitest';

import { deployMetaDir, deployRunDir } from '#core/applets/deploy/runner/layout';
import { createDeployRunner } from '#core/applets/deploy/runner/runner';
import { buildStageScript } from '#core/applets/deploy/runner/script';
import type {
  ResolvedRecipe,
  StageEvent,
  StageHandle,
  StageInput,
  StageName,
  StageOutcome,
} from '#core/applets/deploy/runner/types';
import { shellQuote } from '#core/util/shell-quote';
import { credential } from './live';

// The deploy runner against the test environment's php-app container (deploy applet design §5; test/env/README.md,
// "PHP app server"), directly and through bastion-a: real stages, git, Composer, the health check and the mask. Each
// test deploys its own branch of /srv/git/app.git into its own /srv/deploy/<id>.

const GENERATED_DIR = process.env['SUITE_TEST_ENV_HOME']?.trim() || path.join(homedir(), '.suite-test-env');
const KEY = path.join(GENERATED_DIR, 'ssh', 'id_ed25519');
const SSH_USER = credential('SUITE_SSH_USER');
const SECRET = 'very-secret-db-password';
const runner = createDeployRunner();

const hostKeys = (server: string): string[] =>
  ['ssh_host_ed25519_key.pub', 'ssh_host_rsa_key.pub'].map(
    (file) =>
      readFileSync(path.join(GENERATED_DIR, 'hostkeys', server, file), 'utf8')
        .trim()
        .split(/\s+/)[1] ?? '',
  );

const hop = (host: string, port: number): ResolvedSshHop => ({
  host,
  port,
  user: SSH_USER,
  auth: 'key',
  keyFiles: [KEY],
  agent: null,
});

const gate = createEgressGate({ sink: memoryLedgerSink() });
const purpose: EgressPurpose = {
  applet: 'deploy',
  reason: 'deploy runner test',
  source: { kind: 'server', id: 'php-app' },
};
const sessions: SshSession[] = [];
afterAll(() => Promise.all(sessions.map((session) => session.close())));

/** A session on php-app, direct (127.0.0.1:22023) or through bastion-a, accepting exactly the test host keys. */
async function connect(through: 'direct' | 'bastion' = 'direct'): Promise<SshSession> {
  const hops =
    through === 'direct' ? [hop('127.0.0.1', 22023)] : [hop('127.0.0.1', 22022), hop('php-app', 22)];
  const servers = through === 'direct' ? ['php-app'] : ['bastion-a', 'php-app'];
  const session = await openSshSession({
    hops,
    keepaliveIntervalMs: 10_000,
    keepaliveCountMax: 3,
    readyTimeoutMs: 20_000,
    verifyHostKey: (index, key) =>
      Promise.resolve(
        hostKeys(servers[index] ?? '').includes(key.keyBase64) &&
          key.fingerprintSha256 === fingerprintSha256(key.keyBase64)
          ? 'accept'
          : 'reject',
      ),
    keyboardInteractive: () => Promise.resolve(null),
    getSecret: () => Promise.resolve(null),
    openSocket: (target, signal) => gate.connectTcp({ ...target, protocol: 'ssh' }, purpose, signal),
  });
  sessions.push(session);
  return session;
}

async function sh(session: SshSession, script: string): Promise<string> {
  const result = await session.exec(`bash -c ${shellQuote(script)}`);
  if (result.code !== 0) throw new Error(`exit ${result.code}: ${result.stderr}`);
  return result.stdout;
}

interface Target {
  id: string;
  path: string;
  branch: string;
}

/** A fresh deploy path with shared/.env and the SQLite files, and a branch of the fixture repository for this test. */
async function target(session: SshSession): Promise<Target> {
  const id = `t${randomBytes(5).toString('hex')}`;
  const deployPath = `/srv/deploy/${id}`;
  await sh(
    session,
    `mkdir -p ${shellQuote(`${deployPath}/shared/database`)} && cd ${shellQuote(`${deployPath}/shared`)} && ` +
      `printf 'APP_ENV=production\\nAPP_KEY=base64:dGVzdC1rZXktdGVzdC1rZXktdGVzdC1rZXktMTI=\\nDB_PASSWORD=${SECRET}\\n' > .env && ` +
      `touch database/database.sqlite database/second.sqlite && ` +
      `git --git-dir=/srv/git/app.git branch ${shellQuote(id)} main`,
  );
  return { id, path: deployPath, branch: id };
}

/** Commits files (path → contents, null to delete) to the test's branch, on the server. */
async function commit(
  session: SshSession,
  branch: string,
  message: string,
  files: Record<string, string | null>,
) {
  const writes = Object.entries(files).map(([file, contents]) =>
    contents === null
      ? `git rm -q -- ${shellQuote(file)}`
      : `mkdir -p "$(dirname -- ${shellQuote(file)})" && printf '%s' ${shellQuote(contents)} > ${shellQuote(file)}`,
  );
  await sh(
    session,
    [
      'set -e',
      'd=$(mktemp -d)',
      `git clone -q --branch ${shellQuote(branch)} /srv/git/app.git "$d"`,
      'cd "$d"',
      ...writes,
      'git add -A',
      `git -c user.name=Tester -c user.email=tester@example.com commit -qm ${shellQuote(message)}`,
      `git push -q origin HEAD:${shellQuote(branch)}`,
      'rm -rf "$d"',
    ].join('\n'),
  );
}

const recipe = (t: Target, extra: Partial<ResolvedRecipe> = {}): ResolvedRecipe => ({
  repository: '/srv/git/app.git',
  php: null,
  keepReleases: 5,
  shared: ['.env', 'database/database.sqlite', 'database/second.sqlite'],
  build: ['composer install --no-dev --no-interaction --prefer-dist --no-progress'],
  migrate: { run: 'php artisan migrate --force', preview: 'laravel' },
  beforeSwitch: [],
  afterSwitch: [],
  healthCheck: { url: `http://${t.id}.deploy.test:8080/up`, expectStatus: 200, timeoutSeconds: 6 },
  timeoutMinutes: 10,
  steps: [],
  ...extra,
});

let deployCount = 0;

function stage(
  t: Target,
  name: StageName,
  deployId: string,
  rec: ResolvedRecipe,
  extra: Partial<StageInput> = {},
) {
  return buildStageScript({
    stage: name,
    deployId,
    marker: randomBytes(16).toString('hex'),
    path: t.path,
    strategy: name === 'script' ? 'script' : 'releases',
    recipe: rec,
    environmentKey: 'staging',
    branch: t.branch,
    ref: t.branch,
    releaseId: null,
    sha: null,
    by: 'Integration test',
    startedAt: new Date().toISOString(),
    migrationCount: 0,
    ...extra,
  });
}

async function collect(handle: StageHandle, onEvent?: (event: StageEvent) => void): Promise<StageEvent[]> {
  const events: StageEvent[] = [];
  for await (const event of handle.events) {
    events.push(event);
    onEvent?.(event);
  }
  return events;
}

const outcomeOf = (events: StageEvent[]): StageOutcome | undefined =>
  (events.at(-1) as Extract<StageEvent, { type: 'stage' }> | undefined)?.outcome;
const of = <T extends StageEvent['type']>(events: StageEvent[], type: T) =>
  events.filter((event): event is Extract<StageEvent, { type: T }> => event.type === type);
const output = (events: StageEvent[]) =>
  of(events, 'output')
    .map((event) => event.text)
    .join('');

interface Deployed {
  deployId: string;
  releaseId: string;
  sha: string;
  prepare: StageEvent[];
  activate: StageEvent[];
}

/** Prepare, then activate (as an approval would), returning both stages' events. */
async function deploy(session: SshSession, t: Target, rec: ResolvedRecipe): Promise<Deployed> {
  deployCount += 1;
  const deployId = `${t.id}-d${deployCount}`;
  const prepare = await collect(await runner.start({ session, script: stage(t, 'prepare', deployId, rec) }));
  expect(outcomeOf(prepare), output(prepare)).toMatchObject({ result: 'ok' });
  const release = of(prepare, 'release')[0];
  if (release === undefined) throw new Error('no release event');
  const migrations = of(prepare, 'migrations')[0];
  const activate = await collect(
    await runner.start({
      session,
      script: stage(t, 'activate', deployId, rec, {
        releaseId: release.releaseId,
        sha: release.sha,
        migrationCount: migrations?.pending.length ?? 0,
      }),
    }),
  );
  return { deployId, releaseId: release.releaseId, sha: release.sha, prepare, activate };
}

const current = (session: SshSession, t: Target) =>
  sh(session, `readlink -- ${shellQuote(`${t.path}/current`)} || true`).then((text) => text.trim());
const releaseFolders = (session: SshSession, t: Target) =>
  sh(session, `ls -1 -- ${shellQuote(`${t.path}/releases`)} 2>/dev/null || true`).then((text) =>
    text.split('\n').filter(Boolean),
  );

const TIMEOUT = 240_000;

describe('the deploy runner on php-app', () => {
  it(
    'deploys with zero downtime: layout, shared links, build, migrations preview and run, health, history',
    async () => {
      const session = await connect();
      const t = await target(session);
      const first = await deploy(session, t, recipe(t));
      expect(outcomeOf(first.activate), output(first.activate)).toEqual({
        result: 'ok',
        failedStep: null,
        exitCode: null,
        revertedTo: null,
        live: true,
      });
      expect(await current(session, t)).toBe(`releases/${first.releaseId}`);
      // The first deploy finds every migration pending and runs them.
      const preview = of(first.prepare, 'migrations')[0];
      expect(preview?.pending.map((m) => m.name)).toEqual([
        '0001_01_01_000000_create_users_and_posts_tables',
        '0001_01_01_000001_create_notes_table_on_second',
      ]);
      expect(preview?.tableMissing).toBe(true);
      expect(of(first.prepare, 'commits')[0]?.commit.subject).toBe('The deploy fixture app');
      expect(
        of(first.activate, 'step')
          .filter((s) => s.state === 'ok')
          .map((s) => s.id),
      ).toEqual(['migrate', 'switch', 'health', 'prune', 'unlock']);
      // The release has the commit's files, no .git, and the shared links.
      const listing = await sh(
        session,
        `cd ${shellQuote(`${t.path}/releases/${first.releaseId}`)} && ls -a && readlink .env database/database.sqlite`,
      );
      expect(listing).toContain('artisan');
      expect(listing).not.toMatch(/^\.git$/m);
      expect(listing).toContain(`${t.path}/shared/.env`);

      // A second deploy of a commit adding a migration: the preview shows its SQL, and the commits since the live one.
      await commit(session, t.branch, 'Add coupons', {
        'database/migrations/2026_10_19_000000_add_coupons.php':
          "<?php\nuse Illuminate\\Database\\Migrations\\Migration;\nuse Illuminate\\Database\\Schema\\Blueprint;\nuse Illuminate\\Support\\Facades\\Schema;\nreturn new class extends Migration {\n    public function up(): void {\n        Schema::create('coupons', function (Blueprint $table) { $table->id(); $table->string('code'); });\n        Schema::table('posts', function (Blueprint $table) { $table->dropColumn('title'); });\n    }\n};\n",
      });
      const second = await deploy(session, t, recipe(t));
      const pending = of(second.prepare, 'migrations')[0];
      expect(pending?.tableMissing).toBe(false);
      expect(pending?.pending.map((m) => m.name)).toEqual(['2026_10_19_000000_add_coupons']);
      expect(pending?.pending[0]?.statements.some((s) => /create table "coupons"/i.test(s.sql))).toBe(true);
      expect(of(second.prepare, 'commits')[0]?.commits.map((c) => c.subject)).toEqual(['Add coupons']);
      expect(of(second.prepare, 'release')[0]?.previousReleaseId).toBe(first.releaseId);
      expect(outcomeOf(second.activate)?.result).toBe('ok');
      expect(await current(session, t)).toBe(`releases/${second.releaseId}`);

      // The server's state, as every machine reads it.
      const state = await runner.read({ session, path: t.path, strategy: 'releases' });
      expect(state.current).toBe(second.releaseId);
      expect(state.releases.map((r) => r.releaseId)).toEqual([second.releaseId, first.releaseId]);
      expect(state.releases[0]).toMatchObject({
        sha: second.sha,
        deployId: second.deployId,
        migrationsRan: 1,
      });
      expect(state.releases[0]?.activatedAt).not.toBeNull();
      expect(state.lock).toBeNull();
      expect(state.history.map((h) => [h.deployId, h.outcome])).toEqual([
        [second.deployId, 'succeeded'],
        [first.deployId, 'succeeded'],
      ]);

      // Roll back to the first release.
      const rollback = await collect(
        await runner.start({
          session,
          script: stage(t, 'rollback', `${t.id}-rb`, recipe(t), {
            releaseId: first.releaseId,
            ref: first.releaseId,
          }),
        }),
      );
      expect(outcomeOf(rollback), output(rollback)).toMatchObject({ result: 'ok', live: true });
      expect(await current(session, t)).toBe(`releases/${first.releaseId}`);
      const after = await runner.read({ session, path: t.path, strategy: 'releases' });
      expect(after.history[0]).toMatchObject({
        deployId: `${t.id}-rb`,
        kind: 'rollback',
        outcome: 'succeeded',
        sha: first.sha,
      });
    },
    TIMEOUT,
  );

  it(
    'masks the .env secret a step prints, on the server, and names a failed step with its exit code',
    async () => {
      const session = await connect();
      const t = await target(session);
      const deployId = `${t.id}-fail`;
      const rec = recipe(t, {
        build: ['grep DB_PASSWORD .env', 'echo "about to fail"; echo boom >&2; exit 7', 'echo never'],
        migrate: null,
      });
      const events = await collect(
        await runner.start({ session, script: stage(t, 'prepare', deployId, rec) }),
      );
      expect(output(events)).toContain('DB_PASSWORD=****');
      expect(output(events)).not.toContain(SECRET);
      expect(outcomeOf(events)).toMatchObject({ result: 'failed', failedStep: 'build:2', exitCode: 7 });
      expect(output(events)).toContain('boom');
      expect(output(events)).not.toContain('never');
      // The log on the server never held it either, the release folder is gone and the lock is free.
      const log = `${deployRunDir(t.path, 'releases', deployId)}/log`;
      expect(await sh(session, `grep -c -- ${shellQuote(SECRET)} ${shellQuote(log)} || true`)).toBe('0\n');
      expect(await releaseFolders(session, t)).toEqual([]);
      expect((await runner.read({ session, path: t.path, strategy: 'releases' })).lock).toBeNull();
    },
    TIMEOUT,
  );

  it(
    'cancels during a build: the release folder goes, the lock is free and current is unchanged',
    async () => {
      const session = await connect();
      const t = await target(session);
      const rec = recipe(t, { build: ['sleep 30'], migrate: null, healthCheck: null });
      const handle = await runner.start({ session, script: stage(t, 'prepare', `${t.id}-c`, rec) });
      const cancels: Promise<void>[] = [];
      const events = await collect(handle, (event) => {
        if (event.type === 'step' && event.id === 'build:1' && event.state === 'running')
          cancels.push(handle.cancel());
      });
      await Promise.all(cancels);
      expect(cancels).toHaveLength(1);
      expect(outcomeOf(events)).toMatchObject({ result: 'cancelled' });
      expect(of(events, 'step').at(-1)).toMatchObject({ id: 'build:1', state: 'cancelled' });
      expect(await releaseFolders(session, t)).toEqual([]);
      expect(await current(session, t)).toBe('');
      expect((await runner.read({ session, path: t.path, strategy: 'releases' })).lock).toBeNull();
    },
    TIMEOUT,
  );

  it(
    'refuses a second deploy while one holds the lock, and cleanup breaks a dead owner’s lock',
    async () => {
      const session = await connect();
      const t = await target(session);
      const slow = recipe(t, { build: ['sleep 20'], migrate: null, healthCheck: null });
      const holder = await runner.start({ session, script: stage(t, 'prepare', `${t.id}-a`, slow) });
      const holderEvents = collect(holder);
      // Wait until the holder has the lock.
      await expect
        .poll(
          async () => (await runner.read({ session, path: t.path, strategy: 'releases' })).lock?.deployId,
          {
            timeout: 30_000,
            interval: 500,
          },
        )
        .toBe(`${t.id}-a`);
      const second = await collect(
        await runner.start({ session, script: stage(t, 'prepare', `${t.id}-b`, slow) }),
      );
      expect(outcomeOf(second)).toMatchObject({ result: 'locked', failedStep: 'lock', exitCode: 75 });
      await holder.cancel();
      await holderEvents;

      // A lock whose owner process is gone is reported dead, and cleanup by its deploy id removes it.
      const meta = deployMetaDir(t.path, 'releases');
      await sh(
        session,
        `mkdir -p ${shellQuote(`${meta}/lock`)} && printf '%s\\n' ${shellQuote(
          `{"deployId":"${t.id}-gone","by":"Bo","state":"activating","pid":999999,"since":"2026-10-20T10:00:00.000Z","releaseId":null}`,
        )} > ${shellQuote(`${meta}/lock/owner.json`)}`,
      );
      const locked = await runner.read({ session, path: t.path, strategy: 'releases' });
      expect(locked.lock).toMatchObject({ deployId: `${t.id}-gone`, alive: false, state: 'activating' });
      await runner.cleanup({
        session,
        path: t.path,
        strategy: 'releases',
        deployId: `${t.id}-other`,
        releaseId: null,
      });
      expect((await runner.read({ session, path: t.path, strategy: 'releases' })).lock).not.toBeNull();
      await runner.cleanup({
        session,
        path: t.path,
        strategy: 'releases',
        deployId: `${t.id}-gone`,
        releaseId: null,
      });
      expect((await runner.read({ session, path: t.path, strategy: 'releases' })).lock).toBeNull();
    },
    TIMEOUT,
  );

  it(
    'switches back when the health check fails, and prune keeps keepReleases',
    async () => {
      const session = await connect();
      const t = await target(session);
      const fast = recipe(t, { build: ['echo prepared-in-build'], migrate: null, keepReleases: 2 });
      const releases: string[] = [];
      for (let i = 0; i < 3; i += 1) {
        await commit(session, t.branch, `Change ${i}`, { [`notes/${i}.txt`]: `change ${i}\n` });
        const done = await deploy(session, t, fast);
        expect(outcomeOf(done.activate), output(done.activate)).toMatchObject({ result: 'ok' });
        // Activate follows the run's log from its own start: prepare's lines aren't read again.
        expect(output(done.prepare)).toContain('prepared-in-build');
        expect(output(done.activate)).not.toContain('prepared-in-build');
        releases.push(done.releaseId);
      }
      // keepReleases 2: the live release and the one before it.
      expect((await releaseFolders(session, t)).sort()).toEqual(releases.slice(1).sort());

      await commit(session, t.branch, 'Break the health check', { 'public/up': null });
      const broken = await deploy(session, t, fast);
      expect(outcomeOf(broken.activate)).toEqual({
        result: 'failed',
        failedStep: 'health',
        exitCode: 1,
        revertedTo: releases[2],
        live: false,
      });
      expect(await current(session, t)).toBe(`releases/${releases[2]}`);
      const state = await runner.read({ session, path: t.path, strategy: 'releases' });
      expect(state.history[0]).toMatchObject({ deployId: broken.deployId, outcome: 'failed' });
      expect(state.lock).toBeNull();
    },
    TIMEOUT,
  );

  it(
    'runs the script strategy in place, through bastion-a',
    async () => {
      const session = await connect('bastion');
      const t = await target(session);
      await sh(
        session,
        `git clone -q --branch ${shellQuote(t.branch)} /srv/git/app.git ${shellQuote(`${t.path}/app`)}`,
      );
      const checkout = { ...t, path: `${t.path}/app` };
      const events = await collect(
        await runner.start({
          session,
          script: stage(
            checkout,
            'script',
            `${t.id}-s`,
            recipe(checkout, { steps: ['git pull --ff-only', 'pwd', 'ls public'] }),
          ),
        }),
      );
      expect(outcomeOf(events), output(events)).toMatchObject({ result: 'ok', live: false });
      expect(output(events)).toContain(`${checkout.path}\n`);
      expect(output(events)).toContain('up\n');
      expect(
        of(events, 'step')
          .filter((s) => s.state === 'ok')
          .map((s) => s.id),
      ).toEqual(['lock', 'steps:1', 'steps:2', 'steps:3', 'unlock']);
      // The metadata folder is in the checkout's .git: the working tree shows nothing new.
      expect(
        await sh(session, `git -C ${shellQuote(checkout.path)} status --porcelain --untracked-files=all`),
      ).toBe('');
      const history = `${deployMetaDir(checkout.path, 'script')}/history.jsonl`;
      expect(await sh(session, `test -s ${shellQuote(history)} && echo kept`)).toBe('kept\n');
    },
    TIMEOUT,
  );

  it(
    'keeps the strategies apart: a script deploy waits while the path’s releases lock is held, and leaves it alone',
    async () => {
      const session = await connect();
      const t = await target(session);
      await sh(
        session,
        `git clone -q --branch ${shellQuote(t.branch)} /srv/git/app.git ${shellQuote(`${t.path}/app`)}`,
      );
      const checkout = { ...t, path: `${t.path}/app` };
      // The releases layout's lock at the same path, as a releases deploy (or a script deploy before #173) holds it.
      const other = `${deployMetaDir(checkout.path, 'releases')}/lock`;
      const owner = `{"deployId":"${t.id}-r","by":"Bo","state":"activating","pid":999999,"since":"2026-10-20T10:00:00.000Z","releaseId":null}`;
      await sh(
        session,
        `mkdir -p ${shellQuote(other)} && printf '%s\\n' ${shellQuote(owner)} > ${shellQuote(`${other}/owner.json`)}`,
      );
      const rec = recipe(checkout, { steps: ['touch never-ran'] });
      const events = await collect(
        await runner.start({ session, script: stage(checkout, 'script', `${t.id}-s`, rec) }),
      );
      expect(outcomeOf(events), output(events)).toMatchObject({
        result: 'locked',
        failedStep: 'lock',
        exitCode: 75,
      });
      expect(await sh(session, `cat -- ${shellQuote(`${other}/owner.json`)}`)).toBe(`${owner}\n`);
      expect(await sh(session, `test -e ${shellQuote(`${checkout.path}/never-ran`)} || echo absent`)).toBe(
        'absent\n',
      );
      const state = await runner.read({ session, path: checkout.path, strategy: 'script' });
      expect(state.lock).toBeNull();
      expect(state.otherLock).toMatchObject({ deployId: `${t.id}-r`, alive: false });
      // Once that lock is gone, the script deploy runs.
      await sh(session, `rm -rf -- ${shellQuote(other)}`);
      const again = await collect(
        await runner.start({ session, script: stage(checkout, 'script', `${t.id}-s2`, rec) }),
      );
      expect(outcomeOf(again), output(again)).toMatchObject({ result: 'ok' });
    },
    TIMEOUT,
  );

  it(
    'refuses a script path whose .git is a link, or that is a folder inside a clone, and writes nothing',
    async () => {
      const session = await connect();
      const t = await target(session);
      const rec = (path: string) => recipe({ ...t, path }, { steps: ['touch never-ran'] });
      const start = (path: string, deployId: string) =>
        runner.start({ session, script: stage({ ...t, path }, 'script', deployId, rec(path)) });
      await sh(
        session,
        [
          `git clone -q --branch ${shellQuote(t.branch)} /srv/git/app.git ${shellQuote(`${t.path}/mono`)}`,
          `mkdir -p ${shellQuote(`${t.path}/linked`)} ${shellQuote(`${t.path}/elsewhere`)}`,
          `ln -s ${shellQuote(`${t.path}/elsewhere`)} ${shellQuote(`${t.path}/linked/.git`)}`,
        ].join(' && '),
      );
      await expect(start(`${t.path}/linked`, `${t.id}-l`)).rejects.toThrow(
        `${t.path}/linked is not a git checkout`,
      );
      expect(await sh(session, `ls -A -- ${shellQuote(`${t.path}/elsewhere`)}`)).toBe('');
      // A monorepo's app folder: the clone's .git is above it, so it has none of its own (deploy docs, targets).
      await expect(start(`${t.path}/mono/public`, `${t.id}-m`)).rejects.toThrow(
        `${t.path}/mono/public is not a git checkout`,
      );
      expect(
        await sh(session, `git -C ${shellQuote(`${t.path}/mono`)} status --porcelain --untracked-files=all`),
      ).toBe('');
    },
    TIMEOUT,
  );

  it(
    're-attaches after the connection drops mid-build, and misses nothing',
    async () => {
      const first = await connect();
      const t = await target(first);
      const deployId = `${t.id}-r`;
      const rec = recipe(t, {
        build: ['echo before; sleep 6; echo after'],
        migrate: null,
        healthCheck: null,
      });
      const handle = await runner.start({ session: first, script: stage(t, 'prepare', deployId, rec) });
      const seen: StageEvent[] = [];
      await expect(
        collect(handle, (event) => {
          seen.push(event);
          if (event.type === 'output' && event.text.includes('before')) void first.close();
        }),
      ).rejects.toBeDefined();
      const second = await connect();
      const attached = await runner.attach({
        session: second,
        runDir: deployRunDir(t.path, 'releases', deployId),
        stage: 'prepare',
        fromOffset: handle.offset(),
      });
      const rest = await collect(attached);
      expect(outcomeOf(rest)?.result).toBe('ok');
      const text = output([...seen, ...rest]);
      expect(text.match(/before/g)).toHaveLength(1);
      expect(text).toContain('after');
    },
    TIMEOUT,
  );

  it(
    "never deploys a pull request's ref: the mirror holds branches and tags only (review of #151)",
    async () => {
      const session = await connect();
      const t = await target(session);
      // A commit published only as refs/pull/1/head, as GitHub publishes a pull request.
      const pr = (
        await sh(
          session,
          [
            'set -e',
            'd=$(mktemp -d)',
            `git clone -q --branch ${shellQuote(t.branch)} /srv/git/app.git "$d"`,
            'cd "$d"',
            'echo untrusted > untrusted.txt',
            'git add -A',
            'git -c user.name=Contributor -c user.email=c@example.com commit -qm "Untrusted change"',
            `git push -q origin ${shellQuote(`HEAD:refs/pull/${t.id}/head`)}`,
            'git rev-parse HEAD',
            'rm -rf "$d"',
          ].join('\n'),
        )
      ).trim();
      const rec = recipe(t, { build: [], migrate: null, healthCheck: null });
      const refused = await collect(
        await runner.start({ session, script: stage(t, 'prepare', `${t.id}-pr`, rec, { ref: pr }) }),
      );
      expect(outcomeOf(refused)).toMatchObject({ result: 'failed', failedStep: 'fetch' });
      expect(await releaseFolders(session, t)).toEqual([]);
      const refs = await sh(
        session,
        `git --git-dir=${shellQuote(`${deployMetaDir(t.path, 'releases')}/repo`)} for-each-ref --format='%(refname)'`,
      );
      expect(
        refs
          .split('\n')
          .filter(Boolean)
          .every((ref) => /^refs\/(?:heads|tags)\//.test(ref)),
      ).toBe(true);
      await sh(
        session,
        `git --git-dir=/srv/git/app.git update-ref -d ${shellQuote(`refs/pull/${t.id}/head`)}`,
      );
    },
    TIMEOUT,
  );

  it(
    'removes the half-built release when a re-attached prepare has to be killed (review of #151)',
    async () => {
      const first = await connect();
      const t = await target(first);
      const deployId = `${t.id}-k`;
      // A build line that outlives TERM, so the cancel ends in KILL and the stage's own trap never runs.
      const rec = recipe(t, {
        build: ["trap '' TERM; echo stubborn; while :; do sleep 1; done"],
        migrate: null,
        healthCheck: null,
      });
      const handle = await runner.start({ session: first, script: stage(t, 'prepare', deployId, rec) });
      await expect(
        collect(handle, (event) => {
          if (event.type === 'output' && event.text.includes('stubborn')) void first.close();
        }),
      ).rejects.toBeDefined();
      expect(await releaseFolders(await connect(), t)).toHaveLength(1);
      const second = await connect();
      const attached = await runner.attach({
        session: second,
        runDir: deployRunDir(t.path, 'releases', deployId),
        stage: 'prepare',
        fromOffset: handle.offset(),
      });
      const done = collect(attached);
      await attached.cancel();
      expect(outcomeOf(await done)?.result).toBe('cancelled');
      expect(await releaseFolders(second, t)).toEqual([]);
      expect((await runner.read({ session: second, path: t.path, strategy: 'releases' })).lock).toBeNull();
    },
    TIMEOUT,
  );
});
