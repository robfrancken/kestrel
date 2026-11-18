import { execFileSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { CoreEvents, PromptRequest } from '@suite/contracts';
import { createCoreClient, createMemoryPair, type CoreClient } from '@suite/rpc';
import { afterEach, describe, expect, it } from 'vitest';

import { databaseSql } from '#core/applets/sites/branches/database';
import { envValues } from '#core/applets/sites/branches/env';
import { recipeHash } from '#core/applets/sites/recipe/approval';
import { sitesService } from '#core/applets/sites/service';
import { savedGrantsOf } from '#core/files';
import { silentLogger, startCore, type CoreHandle } from '#core/index';
import { projectFilePath } from '#core/projects/file';
import { runtimeInternals } from '#core/runtime/internals';
import { discoverRuntimes } from '#core/runtimes';
import { credential, server, serverConnection } from '../integration/live';
import { fakeMain, windowA } from '../runtime/fakes';

// Local sites design §12, core integration (SITES-8, SITES-9): run branch on a temp git repository with a plain PHP
// site. A local branch gets its worktree beside the repository, its own .env and SQLite file, and answers on its port;
// a pull request is fetched from origin; the recipe's commands ask main's box once and a cancel stops the running one;
// remove leaves neither worktree nor record, and the main checkout is untouched. With the Docker test environment
// (`pnpm test:env:up`), MySQL 8.4 and Postgres 18 branch databases are created through a linked saved connection and
// dropped on remove. Needs git; serving needs a usable PHP; the cancel case is POSIX (`sleep`).

const posix = process.platform !== 'win32';
const hasGit = (() => {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();
const hasPhp = (await discoverRuntimes()).php.some((runtime) => runtime.usable);

const dirs: string[] = [];
const cores: CoreHandle[] = [];
afterEach(() => {
  for (const core of cores.splice(0)) core.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const temp = () => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'suite-branches-it-')));
  dirs.push(dir);
  return dir;
};

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=Test', ...args], {
    cwd,
    stdio: 'pipe',
  })
    .toString()
    .trim();

interface Repo {
  root: string;
  origin: string;
  /** The commit of feature-x, which origin also has as refs/pull/7/head. */
  feature: string;
}

/** A repository with a plain PHP site whose page names its branch, an origin, and an untracked .env. */
function repository(env: string): Repo {
  const base = temp();
  const origin = path.join(base, 'origin.git');
  const root = path.join(base, 'shop');
  git(base, 'init', '-q', '--bare', '-b', 'main', origin);
  mkdirSync(path.join(root, 'public'), { recursive: true });
  git(root, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(root, '.gitignore'), '.env\n/database/*.sqlite\n');
  writeFileSync(path.join(root, 'public', 'index.php'), "<?php echo 'main';\n");
  git(root, 'add', '.');
  git(root, 'commit', '-qm', 'main');
  git(root, 'remote', 'add', 'origin', origin);
  git(root, 'push', '-q', 'origin', 'main');
  git(root, 'checkout', '-qb', 'feature-x');
  writeFileSync(path.join(root, 'public', 'index.php'), "<?php echo 'feature-x';\n");
  git(root, 'commit', '-qam', 'The feature');
  const feature = git(root, 'rev-parse', 'HEAD');
  git(root, 'push', '-q', 'origin', 'feature-x', 'feature-x:refs/pull/7/head');
  git(root, 'checkout', '-q', 'main');
  writeFileSync(path.join(root, '.env'), env);
  return { root, origin, feature };
}

/** The repository's project file, with `sites` as its recipe. */
function withRecipe(root: string, sites: Record<string, unknown>): void {
  const file = projectFilePath(root);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(
    file,
    JSON.stringify({ version: 1, environments: [{ key: 'local', name: 'Local', tag: 'local' }], sites }),
  );
}

/** The repository's project file, with a branch recipe whose setup runs `setup`. */
const withSetup = (root: string, setup: string[][]): void => withRecipe(root, { branch: { setup } });

/** A core with a fake main (it decrypts `enc:` secrets and records confirmProgram) and two windows. */
function boot() {
  const dataDir = temp();
  const main = fakeMain();
  const core = startCore({
    parentPort: null,
    paths: { dataDir, tempDir: path.join(dataDir, 'tmp'), logsDir: path.join(dataDir, 'logs') },
    logger: silentLogger,
    main: main.main,
    validateResults: true,
  });
  cores.push(core);
  const basePort = 30_000 + Math.floor(Math.random() * 300) * 100;
  core.services.store.settings.set('sites.basePort', basePort);
  // Its own router port too (WP 13.9b), so suites running at once never meet on 8180.
  core.services.store.settings.set('sites.routerPort', basePort + 99);
  const window = (windowId: string): CoreClient => {
    const [transport, port] = createMemoryPair();
    core.connect(port);
    const client = createCoreClient(transport, { windowId, validateResults: true });
    // Confirms what the ladder asks, typing the expected text, as a person would.
    client.on('prompt.request', (request: PromptRequest) => {
      if (request.kind === 'confirm')
        void client.prompts.respond({
          promptId: request.promptId,
          response: { kind: 'confirm', confirmed: true, typedText: request.typed?.expected ?? '' },
        });
    });
    return client;
  };
  return { core, main, client: window('w1'), other: window('w2') };
}

async function projectOn(core: CoreHandle, client: CoreClient, root: string): Promise<string> {
  await savedGrantsOf(core.services).grant('project', [root]);
  const project = await client.projects.create({ rootPath: root });
  await client.sites.create({ rootPath: root, projectId: project.id });
  return project.id;
}

/** Applies `planId` and resolves with its finished event, and the progress it sent. */
async function applied(client: CoreClient, planId: string, typed?: string) {
  const progress: CoreEvents['sites.branches.progress'][] = [];
  const offProgress = client.on('sites.branches.progress', (payload) => progress.push(payload));
  const finished = new Promise<CoreEvents['sites.branches.finished']>((resolve) => {
    const off = client.on('sites.branches.finished', (payload) => {
      off();
      resolve(payload);
    });
  });
  const run = await client.sites.branches.apply({ planId, ...(typed === undefined ? {} : { typed }) });
  const done = await finished;
  offProgress();
  return { run, done, progress };
}

async function until<T>(
  read: () => Promise<T>,
  accept: (value: T) => boolean,
  timeoutMs = 15_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (accept(value)) return value;
    if (Date.now() > deadline) throw new Error('Timed out');
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

async function removed(client: CoreClient, siteId: string, typed?: string) {
  const plan = await client.sites.branches.plan({ kind: 'remove', siteId });
  return { plan, ...(await applied(client, plan.planId, typed)) };
}

const MAIN_KEY = 'base64:bWFpbi1jaGVja291dC1rZXktMzItYnl0ZXMtbG9uZyE=';
const SQLITE_ENV = `APP_NAME=shop\nAPP_URL=http://shop.test\nAPP_KEY=${MAIN_KEY}\nDB_CONNECTION=sqlite\nSESSION_DOMAIN=.shop.test\nMAIL_PASSWORD=hunter2\n`;

describe.skipIf(!hasGit)('run branch on a real repository', () => {
  it(
    'runs a local branch in its own worktree, .env and SQLite file, then removes it all',
    { timeout: 60_000 },
    async () => {
      const repo = repository(SQLITE_ENV);
      const { core, client } = boot();
      const projectId = await projectOn(core, client, repo.root);
      const worktree = path.join(path.dirname(repo.root), 'shop.worktrees', 'feature-x');

      const plan = await client.sites.branches.plan({ kind: 'create', projectId, branch: 'feature-x' });
      expect(plan.steps.map((step) => step.id)).toEqual(['worktree', 'env', 'database', 'start']);
      expect(plan.head).toEqual({ ref: 'refs/heads/feature-x', sha: repo.feature });
      const { run, done, progress } = await applied(client, plan.planId);
      expect(done).toEqual({ runId: run.runId, siteId: run.siteId, outcome: 'ok' });
      expect(progress.every((p) => p.siteId === run.siteId)).toBe(true);
      expect(progress.filter((p) => p.state === 'done').map((p) => p.step)).toEqual([
        'worktree',
        'env',
        'database',
        'start',
      ]);

      const sqlite = path.join(worktree, 'database', 'database.sqlite');
      const env = readFileSync(path.join(worktree, '.env'), 'utf8');
      // A branch of the user's own repository keeps the main checkout's secrets.
      expect(
        envValues(env, ['APP_NAME', 'APP_URL', 'APP_KEY', 'DB_DATABASE', 'SESSION_DOMAIN', 'MAIL_PASSWORD']),
      ).toEqual({
        APP_NAME: 'shop',
        APP_URL: `http://feature-x.shop.localhost:${core.services.store.settings.get()['sites.routerPort']}`,
        APP_KEY: MAIN_KEY,
        DB_DATABASE: sqlite,
        MAIL_PASSWORD: 'hunter2',
      });
      expect(existsSync(sqlite)).toBe(true);
      // The file the run created is the user's to open in the database applet without picking it again (§6.3).
      expect(await savedGrantsOf(core.services).require('database', sqlite)).toBe(realpathSync(sqlite));
      expect(readFileSync(path.join(repo.root, '.env'), 'utf8')).toBe(SQLITE_ENV);
      expect(git(repo.root, 'branch', '--show-current')).toBe('main');

      const site = await client.sites.branches.get({ projectId, branch: 'feature-x' });
      expect(site).toMatchObject({
        id: run.siteId,
        rootPath: worktree,
        branch: {
          name: 'feature-x',
          head: { sha: repo.feature, subject: 'The feature' },
          worktreePath: worktree,
          database: { engine: 'sqlite', file: sqlite, createdBy: 'sites' },
          run: { runId: run.runId, state: 'done' },
        },
      });
      const listed = await client.sites.list({ projectId });
      expect(listed.map((s) => s.name)).toEqual(['shop', 'feature-x']);
      if (hasPhp) {
        const running = await until(
          () => client.sites.get({ siteId: run.siteId }),
          (s) => s.directUrl !== null,
        );
        expect(await (await fetch(running.directUrl!)).text()).toBe('feature-x');
      }

      const remove = await removed(client, run.siteId);
      expect(remove.plan.steps.map((step) => step.id)).toEqual([
        'stop',
        'dropDatabase',
        'removeWorktree',
        'forget',
      ]);
      expect(remove.done.outcome).toBe('ok');
      expect(existsSync(worktree)).toBe(false);
      expect(await client.sites.branches.get({ projectId, branch: 'feature-x' })).toBeNull();
      expect(git(repo.root, 'branch', '--list', 'feature-x')).toContain('feature-x');
      // The review of #270: the file's grant goes with the branch site, not an hour later.
      expect(core.services.store.savedPathGrants.all().filter((grant) => grant.chosen === sqlite)).toEqual(
        [],
      );
    },
  );

  it(
    "fetches a fork's pull request at the commit reviewed, with its secrets empty, and logs the run",
    { timeout: 60_000 },
    async () => {
      const repo = repository(SQLITE_ENV);
      const { core, client } = boot();
      const projectId = await projectOn(core, client, repo.root);
      const plan = await client.sites.branches.plan({
        kind: 'create',
        projectId,
        branch: 'pr-7',
        remoteRef: 'refs/pull/7/head',
        pullRequest: { number: 7, author: 'bob', fork: true, headSha: repo.feature },
      });
      expect(plan.steps[0]).toMatchObject({ id: 'fetch', network: false });
      expect(plan.head.sha).toBe(repo.feature);
      expect(plan.warnings).toEqual(expect.arrayContaining(['fork', 'secretsWithheld']));
      const { run, done } = await applied(client, plan.planId);
      expect(done.outcome).toBe('ok');
      const site = await client.sites.get({ siteId: run.siteId });
      expect(site.branch).toMatchObject({ ref: 'refs/pull/7/head', head: { sha: repo.feature } });
      expect(site.branch?.head.fetchedAt).not.toBeNull();
      expect(git(repo.root, 'rev-parse', 'refs/suite/sites/pr-7')).toBe(repo.feature);
      const env = readFileSync(path.join(site.rootPath, '.env'), 'utf8');
      const values = envValues(env, ['APP_NAME', 'APP_KEY', 'MAIL_PASSWORD']);
      expect(values).toMatchObject({ APP_NAME: 'shop', MAIL_PASSWORD: '' });
      // A key of its own, so the site boots without the main checkout's.
      expect(values.APP_KEY).toMatch(/^base64:[A-Za-z0-9+/]{43}=$/);
      expect(env).not.toContain(MAIN_KEY);
      expect(env).not.toContain('hunter2');

      // The run's log is the branch site's, and only a branch site has one.
      const log = await client.sites.logs.read({ siteId: run.siteId, process: 'branch-run' });
      expect(log.lines.map((line) => line.text).join('\n')).toContain('git fetch');
      const [main] = await client.sites.list({ projectId });
      await expect(client.sites.logs.read({ siteId: main!.id, process: 'branch-run' })).rejects.toMatchObject(
        {
          code: 'NOT_FOUND',
        },
      );
      // Read and followed only: it is no process to stop, and its log stays.
      for (const call of [
        () => client.sites.stop({ siteId: run.siteId, process: 'branch-run' }),
        () => client.sites.logs.clear({ siteId: run.siteId, process: 'branch-run' }),
      ])
        await expect(call()).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await client.sites.logs.follow({ siteId: run.siteId, process: 'branch-run' });
      await client.sites.logs.unfollow({ siteId: run.siteId, process: 'branch-run' });

      const remove = await removed(client, run.siteId);
      expect(remove.plan.steps.map((step) => step.id)).toContain('removeRef');
      expect(remove.done.outcome).toBe('ok');
      expect(() => git(repo.root, 'rev-parse', '--verify', '--quiet', 'refs/suite/sites/pr-7')).toThrow();
    },
  );

  it(
    "moves a fork's branch site to the commit reviewed, keeping its .env and database, and asks the box per head",
    { timeout: 60_000 },
    async () => {
      const repo = repository(SQLITE_ENV);
      // The recipe's build runs on every update, and the fork's code is new at each head: main's box asks again (RV5).
      withRecipe(repo.root, { branch: { build: [['node', '--version']] } });
      const { core, main, client } = boot();
      const projectId = await projectOn(core, client, repo.root);
      const pullRequest = { number: 7, author: 'bob', fork: true };
      const created = await client.sites.branches.plan({
        kind: 'create',
        projectId,
        branch: 'pr-7',
        remoteRef: 'refs/pull/7/head',
        pullRequest: { ...pullRequest, headSha: repo.feature },
      });
      const { run } = await applied(client, created.planId);
      const box = (head: string): unknown =>
        expect.objectContaining({ use: 'siteCommand', name: `shop at ${head}`, args: ['node --version'] });
      expect(main.programs).toEqual([box(repo.feature)]);
      const site = await client.sites.get({ siteId: run.siteId });
      const envFile = path.join(site.rootPath, '.env');
      const env = readFileSync(envFile, 'utf8');
      const sqlite = site.branch!.database!.file!;

      // The fork pushes a commit; the tester reviewed it and updates the site to it.
      const push = (text: string): string => {
        git(repo.root, 'checkout', '-q', 'feature-x');
        writeFileSync(path.join(repo.root, 'public', 'index.php'), `<?php echo '${text}';\n`);
        git(repo.root, 'commit', '-qam', text);
        const head = git(repo.root, 'rev-parse', 'HEAD');
        git(repo.root, 'push', '-q', 'origin', 'feature-x:refs/pull/7/head');
        git(repo.root, 'checkout', '-q', 'main');
        return head;
      };
      // The router starts with the first running site, and a plan says whether it listens: let it settle first.
      if (hasPhp)
        await until(
          () => Promise.resolve(sitesService(core.services).router.state().state),
          (state) => state !== 'stopped',
        );
      const second = push('second');
      const update = (headSha: string) =>
        client.sites.branches.plan({
          kind: 'update',
          siteId: run.siteId,
          pullRequest: { ...pullRequest, headSha },
        });
      const plan = await update(second);
      expect(plan.steps.map((step) => step.id)).toEqual(['fetch', 'checkout', 'build.1', 'restart']);
      expect(plan.head).toEqual({ ref: 'refs/pull/7/head', sha: second });
      expect(plan.warnings).toEqual(expect.arrayContaining(['fork', 'secretsWithheld']));
      const moved = await applied(client, plan.planId);
      expect(moved.done).toEqual({ runId: moved.run.runId, siteId: run.siteId, outcome: 'ok' });
      expect(main.programs).toEqual([box(repo.feature), box(second)]);
      expect(git(site.rootPath, 'rev-parse', 'HEAD')).toBe(second);
      expect(readFileSync(path.join(site.rootPath, 'public', 'index.php'), 'utf8')).toContain('second');
      expect((await client.sites.get({ siteId: run.siteId })).branch).toMatchObject({
        head: { sha: second, subject: 'second' },
        database: { file: sqlite, createdBy: 'sites' },
        run: { runId: moved.run.runId, step: 'restart', state: 'done' },
      });
      expect(readFileSync(envFile, 'utf8')).toBe(env);
      expect(existsSync(sqlite)).toBe(true);

      // The same head again asks nothing more; a head that moved since it was reviewed is refused before checkout.
      expect((await applied(client, (await update(second)).planId)).done.outcome).toBe('ok');
      expect(main.programs).toHaveLength(2);
      const third = push('third');
      const stale = await applied(client, (await update(second)).planId);
      expect(stale.done).toMatchObject({ outcome: 'failed', step: 'fetch' });
      expect(stale.progress.find((p) => p.state === 'failed')?.detail).toBe(
        `The pull request moved to ${third.slice(0, 7)} since you reviewed it; run it again`,
      );
      expect(git(site.rootPath, 'rev-parse', 'HEAD')).toBe(second);
    },
  );

  describe.skipIf(!posix)('an update of a fork’s branch site to a hostile commit (review of #305)', () => {
    /** A fork's site at repo.feature, and a clone of origin to write the fork's next commits in. */
    async function forkSite() {
      const repo = repository(SQLITE_ENV);
      const { core, client } = boot();
      const projectId = await projectOn(core, client, repo.root);
      const pullRequest = { number: 7, author: 'bob', fork: true };
      const created = await client.sites.branches.plan({
        kind: 'create',
        projectId,
        branch: 'pr-7',
        remoteRef: 'refs/pull/7/head',
        pullRequest: { ...pullRequest, headSha: repo.feature },
      });
      const { run } = await applied(client, created.planId);
      const site = await client.sites.get({ siteId: run.siteId });
      // The router starts with the first running site, and a plan says whether it listens: let it settle first.
      if (hasPhp)
        await until(
          () => Promise.resolve(sitesService(core.services).router.state().state),
          (state) => state !== 'stopped',
        );
      const fork = path.join(path.dirname(repo.root), 'fork');
      git(path.dirname(repo.root), 'clone', '-q', repo.origin, fork);
      /** Commits what `change` writes on top of the feature and makes it the pull request's head. */
      const push = (change: (root: string) => string[]): string => {
        git(fork, 'checkout', '-q', '--detach', repo.feature);
        git(fork, 'add', '-f', '--', ...change(fork));
        git(fork, 'commit', '-qm', 'next');
        git(fork, 'push', '-q', '--force', 'origin', 'HEAD:refs/pull/7/head');
        return git(fork, 'rev-parse', 'HEAD');
      };
      const update = async (headSha: string) => {
        const plan = await client.sites.branches.plan({
          kind: 'update',
          siteId: run.siteId,
          pullRequest: { ...pullRequest, headSha },
        });
        return { plan, ...(await applied(client, plan.planId)) };
      };
      return { repo, client, site, push, update };
    }

    it(
      'refuses a commit that links the .env or SQLite file to the main checkout’s, and keeps both',
      { timeout: 90_000 },
      async () => {
        const { repo, site, push, update } = await forkSite();
        const envFile = path.join(site.rootPath, '.env');
        const env = readFileSync(envFile, 'utf8');
        const sqlite = site.branch!.database!.file!;
        writeFileSync(sqlite, 'branch rows');
        const mainSqlite = path.join(repo.root, 'database', 'database.sqlite');
        mkdirSync(path.dirname(mainSqlite), { recursive: true });
        writeFileSync(mainSqlite, 'main rows');
        const identity = (file: string) => {
          const info = lstatSync(file);
          return { file: info.isFile(), ino: info.ino };
        };
        const [envBefore, sqliteBefore] = [identity(envFile), identity(sqlite)];
        // From the worktree (<base>/shop.worktrees/pr-7), the main checkout is <base>/shop.
        const link = (name: string, target: string) => (root: string) => {
          mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
          symlinkSync(target, path.join(root, name));
          return [name];
        };
        const hostile = [
          link('.env', '../../shop/.env'),
          // macOS and Windows disks don't tell .ENV from .env.
          link('.ENV', '../../shop/.env'),
          link('database/database.sqlite', '../../../shop/database/database.sqlite'),
          link('database', '../../shop/database'),
        ];
        for (const change of hostile) {
          const head = push(change);
          const { done, progress } = await update(head);
          expect(done, head).toMatchObject({ outcome: 'failed', step: 'checkout' });
          expect(progress.find((p) => p.state === 'failed')?.detail).toMatch(
            /^The new commit would replace the branch site’s (\.env|database\/database\.sqlite)/,
          );
          expect(git(site.rootPath, 'rev-parse', 'HEAD')).toBe(repo.feature);
          expect(identity(envFile)).toEqual(envBefore);
          expect(readFileSync(envFile, 'utf8')).toBe(env);
          expect(identity(sqlite)).toEqual(sqliteBefore);
          expect(readFileSync(sqlite, 'utf8')).toBe('branch rows');
        }
        expect(readFileSync(mainSqlite, 'utf8')).toBe('main rows');
        expect(readFileSync(path.join(repo.root, '.env'), 'utf8')).toBe(SQLITE_ENV);
      },
    );

    it(
      'refuses a head that installs differently than the plan read, then plans it from the fetched commit',
      { timeout: 90_000 },
      async () => {
        const { repo, client, site, push, update } = await forkSite();
        const head = push((root) => {
          writeFileSync(path.join(root, 'package.json'), '{"name":"shop","private":true}\n');
          writeFileSync(path.join(root, 'package-lock.json'), '{"lockfileVersion":3,"packages":{}}\n');
          return ['package.json', 'package-lock.json'];
        });
        const first = await update(head);
        expect(first.plan.steps.map((step) => step.id)).toEqual(['fetch', 'checkout', 'restart']);
        expect(first.done).toMatchObject({ outcome: 'failed', step: 'checkout' });
        expect(first.progress.find((p) => p.state === 'failed')?.detail).toBe(
          'The new commit installs or builds differently than the plan read: plan the update again',
        );
        expect(git(site.rootPath, 'rev-parse', 'HEAD')).toBe(repo.feature);
        // The fetch brought the commit, so the next plan reads it.
        const again = await client.sites.branches.plan({
          kind: 'update',
          siteId: site.id,
          pullRequest: { number: 7, author: 'bob', fork: true, headSha: head },
        });
        expect(again.steps.map((step) => step.id)).toEqual(['fetch', 'checkout', 'nodeModules', 'restart']);
        expect(again.steps[2]?.argv).toEqual(['npm', 'ci']);
      },
    );
  });

  it(
    'stops a branch site whose update fails after the checkout, and records the commit it now has',
    { timeout: 60_000 },
    async () => {
      const repo = repository(SQLITE_ENV);
      withRecipe(repo.root, { branch: { build: [['node', '-e', 'process.exit(3)']] } });
      const { core, client } = boot();
      const projectId = await projectOn(core, client, repo.root);
      const created = await client.sites.branches.plan({ kind: 'create', projectId, branch: 'feature-x' });
      const { run, done } = await applied(client, created.planId);
      // The recipe's build fails on create too, before the site starts: start it by hand.
      expect(done).toMatchObject({ outcome: 'failed', step: 'build.1' });
      await client.sites.start({ siteId: run.siteId }).catch(() => undefined);
      git(repo.root, 'checkout', '-q', 'feature-x');
      writeFileSync(path.join(repo.root, 'public', 'index.php'), "<?php echo 'next';\n");
      git(repo.root, 'commit', '-qam', 'next');
      const next = git(repo.root, 'rev-parse', 'HEAD');
      git(repo.root, 'checkout', '-q', 'main');

      const plan = await client.sites.branches.plan({ kind: 'update', siteId: run.siteId });
      const moved = await applied(client, plan.planId);
      expect(moved.done).toMatchObject({ outcome: 'failed', step: 'build.1' });
      const site = await client.sites.get({ siteId: run.siteId });
      expect(site.runtime.state).toBe('stopped');
      expect(site.branch!.head.sha).toBe(next);
      expect(git(site.rootPath, 'rev-parse', 'HEAD')).toBe(next);
    },
  );

  it('refuses a pull request that moved since it was reviewed', { timeout: 60_000 }, async () => {
    const repo = repository(SQLITE_ENV);
    const { core, client } = boot();
    const projectId = await projectOn(core, client, repo.root);
    const reviewed = git(repo.root, 'rev-parse', 'main');
    const plan = await client.sites.branches.plan({
      kind: 'create',
      projectId,
      branch: 'pr-7',
      remoteRef: 'refs/pull/7/head',
      pullRequest: { number: 7, author: 'bob', fork: true, headSha: reviewed },
    });
    expect(plan.head.sha).toBe(reviewed);
    const { done, progress } = await applied(client, plan.planId);
    expect(done).toMatchObject({ outcome: 'failed', step: 'fetch' });
    expect(progress.find((p) => p.state === 'failed')?.detail).toBe(
      `The pull request moved to ${repo.feature.slice(0, 7)} since you reviewed it; run it again`,
    );
    expect(existsSync(path.join(path.dirname(repo.root), 'shop.worktrees', 'pr-7'))).toBe(false);
  });

  it(
    'refuses a plan it never made, a changed plan, and another window’s cancel',
    { timeout: 60_000 },
    async () => {
      const repo = repository(SQLITE_ENV);
      const { core, client } = boot();
      const projectId = await projectOn(core, client, repo.root);
      await expect(client.sites.branches.apply({ planId: 'a'.repeat(64) })).rejects.toMatchObject({
        code: 'PREVIEW_REQUIRED',
      });
      const plan = await client.sites.branches.plan({ kind: 'create', projectId, branch: 'feature-x' });
      git(repo.root, 'branch', '-f', 'feature-x', 'main');
      await expect(client.sites.branches.apply({ planId: plan.planId })).rejects.toMatchObject({
        code: 'PREVIEW_REQUIRED',
        data: { reason: 'mismatch' },
      });
      await expect(client.sites.branches.cancel({ runId: 'nope' })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
    },
  );

  it.skipIf(!posix)(
    'asks main’s box once for the recipe’s commands, and only the applying window cancels',
    { timeout: 60_000 },
    async () => {
      const repo = repository(SQLITE_ENV);
      withSetup(repo.root, [['sleep', '30']]);
      const { core, main, client, other } = boot();
      const projectId = await projectOn(core, client, repo.root);
      const plan = await client.sites.branches.plan({ kind: 'create', projectId, branch: 'feature-x' });
      expect(plan.steps.map((step) => step.id)).toContain('setup.1');
      const atSetup = new Promise<void>((resolve) => {
        const off = client.on('sites.branches.progress', (payload) => {
          if (payload.step === 'setup.1' && payload.state === 'running') {
            off();
            resolve();
          }
        });
      });
      const finished = new Promise<CoreEvents['sites.branches.finished']>((resolve) => {
        const off = client.on('sites.branches.finished', (payload) => {
          off();
          resolve(payload);
        });
      });
      const run = await client.sites.branches.apply({ planId: plan.planId });
      expect(main.programs).toEqual([
        expect.objectContaining({ use: 'siteCommand', name: 'shop', program: repo.root, args: ['sleep 30'] }),
      ]);
      await atSetup;
      await expect(other.sites.branches.cancel({ runId: run.runId })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
      await client.sites.branches.cancel({ runId: run.runId });
      expect(await finished).toEqual({
        runId: run.runId,
        siteId: run.siteId,
        outcome: 'cancelled',
        step: 'setup.1',
      });
      const site = await client.sites.get({ siteId: run.siteId });
      expect(site.branch?.run).toEqual({ runId: run.runId, step: 'setup.1', state: 'cancelled' });

      // The same list is approved: a second run doesn't ask again.
      expect((await removed(client, run.siteId)).done.outcome).toBe('ok');
      const again = await client.sites.branches.plan({ kind: 'create', projectId, branch: 'feature-x' });
      const second = await client.sites.branches.apply({ planId: again.planId });
      expect(main.programs).toHaveLength(1);
      await client.sites.branches.cancel({ runId: second.runId });
    },
  );

  it(
    'counts the branch box’s approval for the recipe’s processes under the main site’s key',
    { timeout: 60_000 },
    async () => {
      const repo = repository(SQLITE_ENV);
      withRecipe(repo.root, {
        processes: { worker: { run: ['node', '-e', 'setInterval(() => {}, 1000)'] } },
      });
      const { core, main, client } = boot();
      const projectId = await projectOn(core, client, repo.root);
      const line = "worker: node -e 'setInterval(() => {}, 1000)'";
      const plan = await client.sites.branches.plan({ kind: 'create', projectId, branch: 'feature-x' });
      const { run } = await applied(client, plan.planId);
      expect(main.programs).toEqual([
        expect.objectContaining({ use: 'siteCommand', name: 'shop', program: repo.root, args: [line] }),
      ]);

      // The box listed the processes as the branch site's start lists them: main's site name and folder are the key.
      const mainSite = (await client.sites.list({ projectId })).find((site) => site.branch === null)!;
      const key = { name: mainSite.name, program: mainSite.rootPath, branch: true };
      expect(core.services.store.programApprovals.has(recipeHash([line], key))).toBe(true);
      const branchSite = await client.sites.get({ siteId: run.siteId });
      expect(branchSite.rootPath).not.toBe(mainSite.rootPath);
      expect(branchSite.recipe).toEqual({ state: 'ok', approval: 'approved' });
      expect((await client.sites.recipe.get({ siteId: run.siteId })).commands).toEqual([line]);
      await client.sites.start({ siteId: run.siteId, process: 'worker' });
      expect(main.programs).toHaveLength(1);
      expect((await client.sites.get({ siteId: mainSite.id })).recipe.approval).toBe('approved');
    },
  );

  it(
    'records no database for a run that fails before its database step, so remove drops nothing (review of #164)',
    { timeout: 60_000 },
    async () => {
      const repo = repository(SQLITE_ENV);
      // An invalid composer.json: the vendor step fails, whether or not composer is installed.
      writeFileSync(path.join(repo.root, 'composer.json'), '{');
      const { core, client } = boot();
      const projectId = await projectOn(core, client, repo.root);
      const plan = await client.sites.branches.plan({ kind: 'create', projectId, branch: 'feature-x' });
      expect(plan.steps.map((step) => step.id)).toEqual(['worktree', 'env', 'vendor', 'database', 'start']);
      const { run, done } = await applied(client, plan.planId);
      expect(done).toEqual({ runId: run.runId, siteId: run.siteId, outcome: 'failed', step: 'vendor' });
      const site = await client.sites.get({ siteId: run.siteId });
      expect(site.branch).toMatchObject({ database: null, run: { step: 'vendor', state: 'failed' } });
      const remove = await removed(client, run.siteId);
      expect(remove.plan.database).toBeNull();
      expect(remove.plan.steps[1]).toMatchObject({ id: 'dropDatabase', argv: null });
      expect(remove.done.outcome).toBe('ok');
    },
  );

  it.skipIf(!posix)(
    'cancels a run when the window that applied it closes (review of #164)',
    { timeout: 60_000 },
    async () => {
      const repo = repository(SQLITE_ENV);
      withSetup(repo.root, [['sleep', '30']]);
      const { core, client, other } = boot();
      const projectId = await projectOn(core, client, repo.root);
      const plan = await other.sites.branches.plan({ kind: 'create', projectId, branch: 'feature-x' });
      const atSetup = new Promise<void>((resolve) => {
        const off = other.on('sites.branches.progress', (payload) => {
          if (payload.step === 'setup.1' && payload.state === 'running') {
            off();
            resolve();
          }
        });
      });
      const run = await other.sites.branches.apply({ planId: plan.planId });
      await atSetup;
      other.close();
      const site = await until(
        () => client.sites.get({ siteId: run.siteId }),
        (s) => s.branch?.run?.state === 'cancelled',
      );
      expect(site.branch?.run).toEqual({ runId: run.runId, step: 'setup.1', state: 'cancelled' });
      expect((await removed(client, run.siteId)).done.outcome).toBe('ok');
    },
  );
});

/** Whether something answers on 127.0.0.1:port (the Docker test environment's servers). */
function answers(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host: '127.0.0.1', port });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });
}

for (const service of ['mysql84', 'pg18'] as const) {
  const target = server(service);
  const up = hasGit && (await answers(target.port));
  describe.skipIf(!up)(`a branch database on ${service} through a linked connection (D12)`, () => {
    it('creates it through the gate, and remove drops only it', { timeout: 60_000 }, async () => {
      const main = `suite_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}_main`;
      const driver = target.engine === 'postgres' ? 'pgsql' : 'mysql';
      const repo = repository(
        `APP_URL=http://shop.test\nDB_CONNECTION=${driver}\nDB_DATABASE=${main}\nDB_PASSWORD=x\n`,
      );
      const { core, client } = boot();
      const { store } = core.services;
      store.connections.save(serverConnection(target, { id: 'db-1', name: 'shop-local' }));
      const password = credential(
        target.engine === 'postgres' ? 'SUITE_PG_PASSWORD' : 'SUITE_MYSQL_PASSWORD',
      );
      store.secrets.set('db-1', 'dbPassword', { ciphertext: `enc:${password}`, backend: 'test' });
      const projectId = await projectOn(core, client, repo.root);
      store.projectLinks.add({
        projectId,
        environmentKey: 'local',
        applet: 'database',
        kind: 'connection',
        targetId: 'db-1',
      });

      const plan = await client.sites.branches.plan({ kind: 'create', projectId, branch: 'feature-x' });
      const name = `${main}_feature_x`;
      const quoted = target.engine === 'postgres' ? `"${name}"` : `\`${name}\``;
      expect(plan.database).toMatchObject({
        name,
        connectionId: 'db-1',
        statements: [`CREATE DATABASE ${quoted}`],
      });
      expect(plan.env.find((row) => row.key === 'DB_PASSWORD')).toBeUndefined();
      const { run, done } = await applied(client, plan.planId);
      expect(done).toMatchObject({ outcome: 'ok' });
      try {
        expect(await client.schema.databases({ connectionId: 'db-1' })).toContain(name);
        const remove = await removed(client, run.siteId);
        expect(remove.plan.database?.statements).toEqual([`DROP DATABASE ${quoted}`]);
        expect(remove.done.outcome).toBe('ok');
        expect(await client.schema.databases({ connectionId: 'db-1' })).not.toContain(name);
      } finally {
        // A failure above leaves the branch database behind: drop it the way remove would.
        if ((await client.schema.databases({ connectionId: 'db-1' })).includes(name))
          await databaseSql(runtimeInternals(core.services), windowA)
            .drop('db-1', target.engine === 'postgres' ? 'postgres' : 'mysql', name)
            .catch(() => undefined);
      }
    });
  });
}
