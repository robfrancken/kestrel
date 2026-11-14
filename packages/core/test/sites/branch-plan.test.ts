import path from 'node:path';

import {
  suiteError,
  type BranchPullRequest,
  type ConfirmationRequired,
  type ProjectFile,
  type SiteBranch,
  type Snapshot,
  type SnapshotAction,
  type SnapshotPlan,
} from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import type { SiteFacts } from '#core/applets/sites/detect';
import type { TreeEntry } from '#core/applets/sites/branches/commit';
import type { GitQueries, WorktreeEntry } from '#core/applets/sites/branches/git';
import { buildPlan, type PlanDeps } from '#core/applets/sites/branches/plan';
import { createMemoryStore } from '#core/store/memory';
import type { SiteRecord } from '#core/store/types';
import { connectionConfig } from '../runtime/fakes';

// Local sites design §9.2: the plans, from fake reads. A plan reads only; what it shows is what the job runs, and its
// id changes when anything it would do changes.

const ROOT = path.join('/code', 'shop');
const WORKTREE = path.join('/code', 'shop.worktrees', 'feature-x');
const SHA = 'a'.repeat(40);
const LOCAL = { key: 'local', name: 'Local', tag: 'local' as const };

const FACTS: SiteFacts = {
  kind: 'laravel',
  docroot: 'public',
  laravel: true,
  phpConstraint: null,
  nodeConstraint: null,
  packageManager: 'npm',
  devScript: 'vite',
  vite: true,
  vendor: true,
  nodeModules: true,
  env: 'present',
  database: null,
  appUrl: null,
  queue: false,
  appKey: true,
  script: null,
};

const sqliteEnv =
  'APP_NAME=shop\nAPP_URL=https://shop.test\nDB_CONNECTION=sqlite\nSESSION_DOMAIN=.shop.test\n';
const mysqlEnv = 'APP_URL=https://shop.test\nDB_CONNECTION=mysql\nDB_DATABASE=shop\nDB_PASSWORD=hunter2\n';

const tracked = (name: string, mode = '100644'): TreeEntry => ({ mode, name });
const LARAVEL_COMPOSER = JSON.stringify({ require: { 'laravel/framework': '^12.0' } });
const VITE_PACKAGE = JSON.stringify({ scripts: { dev: 'vite' }, devDependencies: { vite: '^7' } });
/** What every commit holds unless a test says otherwise: the Laravel app FACTS describes, at the worktree's top. */
const COMMIT_TREE: Record<string, TreeEntry[]> = {
  '': [
    tracked('artisan'),
    tracked('composer.json'),
    tracked('composer.lock'),
    tracked('package.json'),
    tracked('package-lock.json'),
    tracked('database', '040000'),
  ],
};
const COMMIT_FILES: Record<string, string> = {
  'composer.json': LARAVEL_COMPOSER,
  'package.json': VITE_PACKAGE,
};

const gate = (requireTypedName: boolean): ConfirmationRequired => ({
  status: 'needsConfirmation',
  token: `token-${Math.random()}`,
  level: 'confirmDestructive',
  environment: 'local',
  connectionName: 'shop-local',
  statements: [],
  requireTypedName,
});

interface Options {
  env?: string | null;
  files?: string[];
  facts?: Partial<SiteFacts>;
  file?: ProjectFile | null;
  commits?: Record<string, string>;
  worktrees?: WorktreeEntry[];
  dirty?: boolean;
  origin?: string | null;
  confirmation?: ConfirmationRequired | null;
  /** The router (WP 13.9b): stopped on 8180 unless a test says otherwise. */
  router?: { listening: boolean; port: number };
  /** `sites.worktreesFolder`, and the folders that exist. */
  worktreesFolder?: string;
  folders?: string[];
  /** A commit's tree by folder, and its files' text by `<commit>:<path>` (an update reads the commit it moves to). */
  tree?: Record<string, Record<string, TreeEntry[]>>;
  blobs?: Record<string, string>;
  /** Files that are there, but as a link. */
  links?: string[];
  realpaths?: Record<string, string>;
  /** The snapshot engine's plans (WP 13.19d), the site's snapshots, and the migrations digests. */
  engine?: (action: SnapshotAction, newId: string) => Omit<SnapshotPlan, 'planId'>;
  snapshots?: Snapshot[];
  seededWith?: Record<string, string>;
  migrations?: string | null;
  autoKeep?: number;
}

/** The engine's plan for an action, naming the id it was built with, as its steps' names do. */
function enginePlan(action: SnapshotAction, newId: string): Omit<SnapshotPlan, 'planId'> {
  const tag = newId.slice(0, 8);
  return {
    action: action.action,
    target: null,
    steps: [
      { title: `Work on ${action.action} ${tag}`, sql: `CREATE DATABASE \`w_${tag}\``, argv: null },
      { title: `Load it`, sql: null, argv: ['mysql', `w_${tag}`] },
    ],
    masking: [],
    checkByHand: [],
    estimateBytes: null,
    confirmation: null,
    warnings: [],
  };
}

function setup(options: Options = {}) {
  const store = createMemoryStore();
  const project = store.projects.insert({
    rootPath: ROOT,
    data: {
      name: 'shop',
      color: null,
      environments: [LOCAL],
      detected: {
        laravel: true,
        phpConstraint: null,
        nodeEngines: null,
        gitRemote: null,
        defaultBranch: null,
        envDatabase: null,
      },
      lastGoodFile: null,
    },
  });
  const files = new Map<string, string>();
  const env = options.env === undefined ? sqliteEnv : options.env;
  if (env !== null) files.set(path.join(ROOT, '.env'), env);
  for (const file of options.files ?? [
    'composer.json',
    'package-lock.json',
    'database/seeders/DatabaseSeeder.php',
  ])
    files.set(path.join(ROOT, file), '');
  const git: GitQueries = {
    topLevel: (cwd) => Promise.resolve(cwd.startsWith(ROOT) ? ROOT : null),
    commit: (_cwd, rev) =>
      Promise.resolve(
        (options.commits ?? { 'refs/heads/feature-x': SHA })[rev] ?? (rev === 'HEAD' ? SHA : null),
      ),
    subject: () => Promise.resolve('A change'),
    originUrl: () =>
      Promise.resolve(options.origin === undefined ? 'git@github.com:acme/shop.git' : options.origin),
    worktrees: () =>
      Promise.resolve(options.worktrees ?? [{ path: ROOT, head: SHA, branch: 'refs/heads/main' }]),
    dirty: () => Promise.resolve(options.dirty ?? false),
    branches: () => Promise.resolve([]),
    entries: (_cwd, commit, folder) => Promise.resolve((options.tree?.[commit] ?? COMMIT_TREE)[folder] ?? []),
    show: (_cwd, commit, file) =>
      Promise.resolve(
        options.blobs?.[`${commit}:${file}`] ??
          (options.tree?.[commit] ? null : (COMMIT_FILES[file] ?? null)),
      ),
  };
  const engine: { action: SnapshotAction; newId: string }[] = [];
  const deps: PlanDeps = {
    store,
    environments: () => Promise.resolve([LOCAL]),
    projectFile: () => Promise.resolve(options.file ?? null),
    git,
    exists: (file) => Promise.resolve(files.has(file)),
    realpath: (file) => Promise.resolve(options.realpaths?.[file] ?? file),
    readText: (file) => Promise.resolve(files.get(file) ?? null),
    isFile: (file) => Promise.resolve(files.has(file) && !(options.links ?? []).includes(file)),
    detect: () => Promise.resolve({ ...FACTS, ...options.facts }),
    php: () => Promise.resolve('/usr/bin/php'),
    confirmation: () => options.confirmation ?? null,
    rung: (_context, riskClass) => Promise.resolve(riskClass === 'execute' ? 'allow' : 'confirm'),
    router: () => options.router ?? { listening: false, port: 8180 },
    worktreesFolder: () => options.worktreesFolder ?? '',
    isFolder: (file) => Promise.resolve((options.folders ?? []).includes(file)),
    snapshots: {
      plan: (action, newId) => {
        engine.push({ action, newId });
        return Promise.resolve((options.engine ?? enginePlan)(action, newId));
      },
      list: (siteId) => (options.snapshots ?? []).filter((snapshot) => snapshot.siteId === siteId),
      seededWith: (snapshotId) => Promise.resolve(options.seededWith?.[snapshotId] ?? null),
      autoKeep: () => options.autoKeep ?? 3,
    },
    seededDigest: () => Promise.resolve(options.migrations === undefined ? 'digest-now' : options.migrations),
  };
  return { store, deps, files, projectId: project.id, engine };
}

const create = (projectId: string, extra: object = {}) => ({
  kind: 'create' as const,
  projectId,
  branch: 'feature-x',
  ...extra,
});

describe('a create plan', () => {
  it('runs a local branch at its commit: worktree, .env, dependencies, SQLite, migrate, seed, build, start', async () => {
    const { deps, projectId } = setup();
    const { plan, job } = await buildPlan(create(projectId), deps);
    expect(plan.steps.map((step) => step.id)).toEqual([
      'worktree',
      'env',
      'vendor',
      'nodeModules',
      'database',
      'migrate',
      'seed',
      'build.1',
      'start',
    ]);
    expect(plan.head).toEqual({ ref: 'refs/heads/feature-x', sha: SHA });
    expect(plan.site).toEqual({
      name: 'feature-x',
      slug: 'feature-x',
      url: 'http://feature-x.shop.localhost:8180',
      worktreePath: WORKTREE,
    });
    expect(plan.steps[0]?.argv).toEqual(['git', 'worktree', 'add', '--detach', '--', WORKTREE, SHA]);
    expect(plan.steps.find((step) => step.id === 'migrate')?.argv).toEqual([
      '/usr/bin/php',
      'artisan',
      'migrate',
      '--force',
    ]);
    // Composer runs with the site's PHP; which Composer file is found when the step runs.
    expect(plan.steps.find((step) => step.id === 'vendor')).toMatchObject({
      argv: ['/usr/bin/php', 'composer', 'install', '--no-interaction'],
      network: true,
    });
    expect(plan.steps.find((step) => step.id === 'build.1')?.argv).toEqual(['npm', 'run', 'build']);
    const sqlite = path.join(WORKTREE, 'database', 'database.sqlite');
    expect(plan.env).toEqual([
      {
        key: 'APP_URL',
        from: 'https://shop.test',
        to: 'http://feature-x.shop.localhost:8180',
        masked: false,
      },
      { key: 'DB_DATABASE', from: null, to: sqlite, masked: false },
      { key: 'SESSION_DOMAIN', from: '.shop.test', to: null, masked: false },
    ]);
    expect(plan.database).toEqual({
      engine: 'sqlite',
      name: 'database.sqlite',
      connectionId: null,
      statements: [],
      confirmation: null,
    });
    expect(plan.approval).toEqual({ riskClass: 'execute', rung: 'allow', typedText: null });
    expect(plan.warnings).toEqual(['noRouter']);
    expect(job.create).toMatchObject({
      slug: 'feature-x-shop',
      viteOff: true,
      branch: { head: { sha: SHA } },
    });
    // Recorded by the database step once it exists (review of #164), never before.
    expect(job.create?.branch.database).toBeNull();
  });

  it('fetches a pull request first and runs what the fetch brings, warning about a fork', async () => {
    const { deps, projectId } = setup();
    const { plan } = await buildPlan(
      create(projectId, {
        branch: 'pr-7',
        remoteRef: 'refs/pull/7/head',
        pullRequest: { number: 7, author: 'bob', fork: true },
      }),
      deps,
    );
    expect(plan.steps.slice(0, 2)).toEqual([
      {
        id: 'fetch',
        title: 'Fetch refs/pull/7/head from origin',
        // Into a ref of its own: FETCH_HEAD is shared with the user's own fetches.
        argv: [
          'git',
          'fetch',
          '--no-tags',
          '--no-recurse-submodules',
          '--',
          'origin',
          '+refs/pull/7/head:refs/suite/sites/pr-7',
        ],
        network: true,
      },
      expect.objectContaining({
        id: 'worktree',
        argv: [
          'git',
          'worktree',
          'add',
          '--detach',
          '--',
          path.join('/code', 'shop.worktrees', 'pr-7'),
          'refs/suite/sites/pr-7',
        ],
      }),
    ]);
    expect(plan.head).toEqual({ ref: 'refs/pull/7/head', sha: null });
    expect(plan.pullRequest).toEqual({ number: 7, author: 'bob', fork: true });
    expect(plan.warnings).toContain('fork');
  });

  it("shows the pull request's head the user reviewed, and pins the fetch to it", async () => {
    const { deps, projectId } = setup();
    const pull = (headSha?: string) =>
      create(projectId, {
        branch: 'pr-7',
        remoteRef: 'refs/pull/7/head',
        pullRequest: { number: 7, author: 'bob', fork: false, ...(headSha ? { headSha } : {}) },
      });
    const headSha = 'b'.repeat(40);
    const { plan, job } = await buildPlan(pull(headSha), deps);
    expect(plan.head).toEqual({ ref: 'refs/pull/7/head', sha: headSha });
    expect(job.steps[0]).toMatchObject({ do: 'fetch', expected: headSha });
    const unpinned = await buildPlan(pull(), deps);
    expect(unpinned.job.steps[0]).toMatchObject({ do: 'fetch', expected: null });
    expect(unpinned.plan.planId).not.toBe(plan.planId);
  });

  it("writes a fork's secrets empty and says so; a same-repository branch keeps them", async () => {
    const { deps, projectId } = setup({
      env: `${mysqlEnv}REDIS_URL=redis://:s3cret@127.0.0.1\nRESEND_KEY=re_123\nAPP_KEY=base64:main\nLOG_LEVEL=debug\n`,
    });
    const run = (extra: object) => buildPlan(create(projectId, { branch: 'pr-7', ...extra }), deps);
    // By allow-list: a key the name rule misses (RESEND_KEY) is withheld too, and APP_KEY gets a new value.
    const withheld = ['DB_PASSWORD', 'REDIS_URL', 'RESEND_KEY', 'APP_KEY'].map((key) => ({
      key,
      from: null,
      to: null,
      masked: true,
    }));

    const fork = await run({
      remoteRef: 'refs/pull/7/head',
      pullRequest: { number: 7, author: 'bob', fork: true },
    });
    expect(fork.plan.env).toEqual(expect.arrayContaining(withheld));
    expect(fork.plan.env.map((row) => row.key)).not.toContain('LOG_LEVEL');
    expect(fork.plan.warnings).toEqual(expect.arrayContaining(['fork', 'secretsWithheld']));
    expect(fork.plan.steps.find((step) => step.id === 'env')?.title).toBe(
      'Write the branch’s .env from .env, with its secrets left empty',
    );
    expect(fork.job.steps.find((step) => step.do === 'env')).toMatchObject({ withhold: true });
    // A pull request ref that doesn't say where it comes from (a typed #7, a link) is treated as a fork's, and says so.
    expect((await run({ remoteRef: 'refs/pull/7/head' })).plan.warnings).toEqual(
      expect.arrayContaining(['fork', 'secretsWithheld']),
    );

    for (const trusted of [
      await run({ remoteRef: 'refs/pull/7/head', pullRequest: { number: 7, author: 'ana', fork: false } }),
      await buildPlan(create(projectId), deps),
    ]) {
      expect(trusted.plan.env.map((row) => row.key)).not.toContain('DB_PASSWORD');
      expect(trusted.plan.warnings).not.toContain('secretsWithheld');
      expect(trusted.plan.warnings).not.toContain('fork');
      expect(trusted.job.steps.find((step) => step.do === 'env')).toMatchObject({ withhold: false });
    }
  });

  it("refuses to copy the main SQLite database into a run of someone else's code", async () => {
    const { deps, projectId } = setup();
    const pull = { branch: 'pr-7', remoteRef: 'refs/pull/7/head', database: 'copy' };
    await expect(buildPlan(create(projectId, pull), deps)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      message:
        'Copying would hand the main database to the pull request’s code: choose seed, migrate or empty',
    });
    const same = { ...pull, pullRequest: { number: 7, author: 'ana', fork: false } };
    expect((await buildPlan(create(projectId, same), deps)).job.database).toMatchObject({ mode: 'copy' });
  });

  it("runs a local branch at its own commit: a pull request's headSha pins fetched runs only", async () => {
    const { deps, projectId } = setup();
    const { plan, job } = await buildPlan(
      create(projectId, { pullRequest: { number: 7, author: 'ana', fork: false, headSha: 'b'.repeat(40) } }),
      deps,
    );
    expect(plan.head).toEqual({ ref: 'refs/heads/feature-x', sha: SHA });
    expect(job.steps.map((step) => step.do)).not.toContain('fetch');
  });

  it('fetches a branch that isn’t local, and needs an origin for it', async () => {
    const { deps, projectId } = setup({ commits: {} });
    expect((await buildPlan(create(projectId), deps)).plan.steps[0]?.argv).toEqual([
      'git',
      'fetch',
      '--no-tags',
      '--no-recurse-submodules',
      '--',
      'origin',
      '+refs/heads/feature-x:refs/suite/sites/feature-x',
    ]);
    const { deps: none, projectId: id } = setup({ commits: {}, origin: null });
    await expect(buildPlan(create(id), none)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('gives MySQL a database through the environment’s linked connection, with the gate’s answer', async () => {
    const { deps, store, projectId } = setup({ env: mysqlEnv, confirmation: gate(true) });
    store.connections.save(connectionConfig({ id: 'db-1', engine: 'mysql', name: 'shop-local' }));
    store.projectLinks.add({
      projectId,
      environmentKey: 'local',
      applet: 'database',
      kind: 'connection',
      targetId: 'db-1',
    });
    const { plan } = await buildPlan(create(projectId), deps);
    expect(plan.database).toMatchObject({
      engine: 'mysql',
      name: 'shop_feature_x',
      connectionId: 'db-1',
      statements: ['CREATE DATABASE `shop_feature_x`'],
      confirmation: { requireTypedName: true },
    });
    expect(plan.approval.typedText).toBe('shop-local');
    expect(plan.env.find((row) => row.key === 'DB_DATABASE')).toEqual({
      key: 'DB_DATABASE',
      from: 'shop',
      to: 'shop_feature_x',
      masked: false,
    });
    expect(plan.env.map((row) => row.key)).not.toContain('DB_PASSWORD');
    expect(plan.warnings).not.toContain('noConnection');
  });

  it("warns when the linked connection's server isn't the .env's DB_HOST and DB_PORT", async () => {
    const warnings = async (env: string, connection: { host: string | null; port: number | null }) => {
      const { deps, store, projectId } = setup({ env });
      store.connections.save(connectionConfig({ id: 'db-1', engine: 'mysql', ...connection }));
      store.projectLinks.add({
        projectId,
        environmentKey: 'local',
        applet: 'database',
        kind: 'connection',
        targetId: 'db-1',
      });
      return (await buildPlan(create(projectId), deps)).plan.warnings;
    };
    const local = { host: '127.0.0.1', port: 3306 };
    expect(await warnings(`${mysqlEnv}DB_HOST=10.0.0.5\nDB_PORT=3306\n`, local)).toContain('dbHostMismatch');
    expect(await warnings(`${mysqlEnv}DB_HOST=127.0.0.1\nDB_PORT=3307\n`, local)).toContain('dbHostMismatch');
    // The same server: loopback names alike, and the engine's default port when either leaves it out.
    expect(await warnings(`${mysqlEnv}DB_HOST=localhost\nDB_PORT=3306\n`, local)).not.toContain(
      'dbHostMismatch',
    );
    expect(await warnings(mysqlEnv, { host: 'localhost', port: null })).not.toContain('dbHostMismatch');
    expect(
      await warnings(`${mysqlEnv}DB_HOST=DB.internal\n`, { host: 'db.internal', port: null }),
    ).not.toContain('dbHostMismatch');
  });

  it('quotes a Postgres database for Postgres, and warns when no connection is linked', async () => {
    const { deps, projectId } = setup({ env: 'DB_CONNECTION=pgsql\nDB_DATABASE=shop\n' });
    const { plan } = await buildPlan(create(projectId), deps);
    expect(plan.database).toMatchObject({
      connectionId: null,
      statements: ['CREATE DATABASE "shop_feature_x"'],
      confirmation: null,
    });
    expect(plan.warnings).toContain('noConnection');
  });

  it('skips the seed and warns without a DatabaseSeeder; empty skips migrate too', async () => {
    const { deps, projectId } = setup({ files: ['composer.json'] });
    const { plan } = await buildPlan(create(projectId), deps);
    expect(plan.steps.map((step) => step.id)).toContain('migrate');
    expect(plan.steps.map((step) => step.id)).not.toContain('seed');
    expect(plan.warnings).toContain('noSeeder');
    const empty = await buildPlan(create(projectId, { database: 'empty' }), deps);
    expect(empty.plan.steps.map((step) => step.id)).not.toContain('migrate');
  });

  it('runs the recipe’s setup and build, sets its env, and lists its commands for main’s box', async () => {
    const file: ProjectFile = {
      version: 1,
      environments: [LOCAL],
      sites: {
        branch: {
          setup: [['{php}', 'artisan', 'storage:link']],
          build: [['{pm}', 'run', 'build:branch']],
          env: { MAIL_MAILER: 'log' },
        },
      },
    };
    const { deps, projectId } = setup({ file });
    const { plan, job } = await buildPlan(create(projectId), deps);
    expect(plan.steps.map((step) => step.id)).toEqual(expect.arrayContaining(['setup.1', 'build.1']));
    expect(plan.steps.find((step) => step.id === 'setup.1')?.argv).toEqual([
      '/usr/bin/php',
      'artisan',
      'storage:link',
    ]);
    expect(plan.env).toContainEqual({ key: 'MAIL_MAILER', from: null, to: 'log', masked: false });
    expect(job.recipeLines).toEqual(["'{php}' artisan storage:link", "'{pm}' run build:branch"]);
    expect(job.processLines).toEqual([]);
  });

  it('lists the recipe’s processes in the same box, so one approval covers the branch site’s start (§10.1)', async () => {
    const file: ProjectFile = {
      version: 1,
      environments: [LOCAL],
      sites: {
        processes: { horizon: { run: ['{php}', 'artisan', 'horizon'] }, queue: null },
        branch: { setup: [['{php}', 'artisan', 'storage:link']] },
      },
    };
    const { deps, projectId } = setup({ file });
    const { job } = await buildPlan(create(projectId), deps);
    expect(job.processLines).toEqual(["horizon: '{php}' artisan horizon"]);
    expect(job.recipeLines).toEqual(["'{php}' artisan storage:link", "horizon: '{php}' artisan horizon"]);
  });

  it('warns when the main checkout has the branch checked out, and runs it detached anyway', async () => {
    const { deps, projectId } = setup({
      worktrees: [{ path: ROOT, head: SHA, branch: 'refs/heads/feature-x' }],
    });
    expect((await buildPlan(create(projectId), deps)).plan.warnings).toContain('branchCheckedOut');
  });

  it('runs a plain PHP folder without a .env: no env, database, migrate or build step', async () => {
    const { deps, projectId } = setup({
      env: null,
      files: [],
      facts: { kind: 'php', laravel: false, vite: false, packageManager: null },
    });
    expect((await buildPlan(create(projectId), deps)).plan.steps.map((step) => step.id)).toEqual([
      'worktree',
      'start',
    ]);
  });

  it.each<[string, Options, object]>([
    ['a driver it can’t give a branch database', { env: 'DB_CONNECTION=sqlsrv\n' }, {}],
    // WP 13.19d: a server's database copies through the snapshot engine, when the main .env names one.
    [
      'copying a MySQL database the main .env doesn’t name',
      { env: 'DB_CONNECTION=mysql\n' },
      { database: 'copy' },
    ],
  ])('refuses %s', async (_, options, extra) => {
    const { deps, projectId } = setup(options);
    await expect(buildPlan(create(projectId, extra), deps)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('refuses a folder that exists, a branch that runs already, and a folder outside git', async () => {
    const exists = setup();
    exists.files.set(WORKTREE, '');
    await expect(buildPlan(create(exists.projectId), exists.deps)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });

    const twice = setup();
    twice.store.sites.insert(branchSite(twice.projectId));
    await expect(buildPlan(create(twice.projectId), twice.deps)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });

    const plain = setup();
    plain.deps.git = { ...plain.deps.git, topLevel: () => Promise.resolve(null) };
    await expect(buildPlan(create(plain.projectId), plain.deps)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });

  it('has the same id for the same run whatever the gate’s token, and another when the branch moves', async () => {
    const { deps, projectId } = setup({ env: mysqlEnv, confirmation: gate(false) });
    const first = await buildPlan(create(projectId), deps);
    deps.confirmation = () => gate(false);
    expect((await buildPlan(create(projectId), deps)).plan.planId).toBe(first.plan.planId);
    deps.git = { ...deps.git, commit: () => Promise.resolve('b'.repeat(40)) };
    expect((await buildPlan(create(projectId), deps)).plan.planId).not.toBe(first.plan.planId);
  });
});

function branchSite(
  projectId: string,
  database: 'mysql' | 'sqlite' | null = 'mysql',
): Omit<SiteRecord, 'id' | 'createdAt' | 'updatedAt'> {
  return {
    name: 'feature-x',
    slug: 'feature-x-shop',
    rootPath: WORKTREE,
    projectId,
    environmentKey: 'local',
    phpSetting: '',
    processes: {},
    branch: {
      name: 'feature-x',
      slug: 'feature-x',
      ref: 'refs/heads/feature-x',
      head: { sha: SHA, subject: 'A change', fetchedAt: null },
      mainSiteId: 'main',
      worktreePath: WORKTREE,
      database:
        database === 'mysql'
          ? { engine: 'mysql', name: 'shop_feature_x', connectionId: 'db-1', file: null, createdBy: 'sites' }
          : database === 'sqlite'
            ? {
                engine: 'sqlite',
                name: 'database.sqlite',
                connectionId: null,
                file: path.join(WORKTREE, 'database', 'database.sqlite'),
                createdBy: 'sites',
              }
            : null,
      run: null,
    },
  };
}

// WP 13.9b: the router's port from `sites.routerPort`, `noRouter` only while it isn't listening, and the
// `sites.worktreesFolder` setting, checked when the plan is made.
describe('the router and the worktrees folder in a create plan', () => {
  it('names the branch on the router’s port, and warns noRouter only while the router isn’t listening', async () => {
    const listening = setup({ router: { listening: true, port: 8280 } });
    const { plan } = await buildPlan(create(listening.projectId), listening.deps);
    expect(plan.site.url).toBe('http://feature-x.shop.localhost:8280');
    expect(plan.env.find((change) => change.key === 'APP_URL')?.to).toBe(
      'http://feature-x.shop.localhost:8280',
    );
    expect(plan.warnings).toEqual([]);
    const onEighty = setup({ router: { listening: true, port: 80 } });
    expect((await buildPlan(create(onEighty.projectId), onEighty.deps)).plan.site.url).toBe(
      'http://feature-x.shop.localhost',
    );
  });

  it('puts the worktree in <folder>/<repository folder>.worktrees when sites.worktreesFolder is set', async () => {
    const folder = path.join('/elsewhere', 'trees');
    const { deps, projectId } = setup({ worktreesFolder: folder, folders: [folder] });
    const { plan } = await buildPlan(create(projectId), deps);
    const worktree = path.join(folder, 'shop.worktrees', 'feature-x');
    expect(plan.site.worktreePath).toBe(worktree);
    expect(plan.steps[0]?.argv).toEqual(['git', 'worktree', 'add', '--detach', '--', worktree, SHA]);
  });

  it('refuses a worktrees folder that is relative, missing, or inside the Project', async () => {
    for (const [folder, folders] of [
      ['trees', ['trees']],
      [path.join('/elsewhere', 'gone'), []],
      [path.join(ROOT, 'trees'), [path.join(ROOT, 'trees')]],
      [ROOT, [ROOT]],
    ] as const) {
      const { deps, projectId } = setup({ worktreesFolder: folder, folders: [...folders] });
      await expect(buildPlan(create(projectId), deps), folder).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      });
    }
  });
});

describe('reset and remove plans', () => {
  function withSite(options: Options = {}, database: 'mysql' | 'sqlite' | null = 'mysql') {
    const context = setup(options);
    context.store.connections.save(connectionConfig({ id: 'db-1', engine: 'mysql', name: 'shop-local' }));
    context.files.set(WORKTREE, '');
    context.files.set(path.join(WORKTREE, 'database', 'seeders', 'DatabaseSeeder.php'), '');
    const site = context.store.sites.insert(branchSite(context.projectId, database));
    return { ...context, siteId: site.id };
  }

  it('resets: stop, drop and create the database, migrate, seed, start (destructive)', async () => {
    const { deps, siteId } = withSite();
    const { plan } = await buildPlan({ kind: 'resetDatabase', siteId }, deps);
    expect(plan.steps.map((step) => step.id)).toEqual([
      'stop',
      'database',
      'migrate',
      'seed',
      'snapshot',
      'start',
    ]);
    expect(plan.database?.statements).toEqual([
      'DROP DATABASE `shop_feature_x`',
      'CREATE DATABASE `shop_feature_x`',
    ]);
    expect(plan.approval).toMatchObject({ riskClass: 'destructive', rung: 'confirm' });
  });

  it('an adopted worktree: remove only forgets it, and its database can’t be reset', async () => {
    const context = setup({ worktrees: [{ path: WORKTREE, head: SHA, branch: 'refs/heads/feature-x' }] });
    context.files.set(WORKTREE, '');
    const record = branchSite(context.projectId, null);
    const site = context.store.sites.insert({
      ...record,
      branch: { ...record.branch!, worktreeOwner: 'user' },
    });

    const { plan } = await buildPlan({ kind: 'remove', siteId: site.id }, context.deps);

    expect(plan.steps.map((step) => [step.id, step.argv])).toEqual([
      ['stop', null],
      ['dropDatabase', null],
      ['removeWorktree', null],
      ['forget', null],
    ]);
    expect(plan.steps.find((step) => step.id === 'removeWorktree')?.title).toMatch(/made outside/i);
    expect(plan.approval.typedText).toBeNull();
    await expect(buildPlan({ kind: 'resetDatabase', siteId: site.id }, context.deps)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'notCreatedHere' },
    });
  });

  it('refuses to reset a site without a database of its own, or a main site', async () => {
    const { deps, siteId } = withSite({}, null);
    await expect(buildPlan({ kind: 'resetDatabase', siteId }, deps)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    const main = withSite();
    const site = main.store.sites.insert({ ...branchSite(main.projectId), rootPath: ROOT, branch: null });
    await expect(buildPlan({ kind: 'remove', siteId: site.id }, main.deps)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });

  it('removes: stop, drop the database it created, remove the registered worktree, forget', async () => {
    const { deps, siteId } = withSite({ worktrees: [{ path: WORKTREE, head: SHA, branch: null }] });
    const { plan } = await buildPlan({ kind: 'remove', siteId }, deps);
    expect(plan.steps.map((step) => step.id)).toEqual(['stop', 'dropDatabase', 'removeWorktree', 'forget']);
    expect(plan.steps[2]?.argv).toEqual(['git', 'worktree', 'remove', '--', WORKTREE]);
    expect(plan.database?.statements).toEqual(['DROP DATABASE `shop_feature_x`']);
    expect(plan.approval.typedText).toBeNull();
  });

  it('deletes the ref its fetch wrote, when there is one, after removing the worktree', async () => {
    const worktrees = [{ path: WORKTREE, head: SHA, branch: null }];
    const fetched = withSite({ worktrees, commits: { 'refs/suite/sites/feature-x': SHA } });
    const { plan } = await buildPlan({ kind: 'remove', siteId: fetched.siteId }, fetched.deps);
    expect(plan.steps.map((step) => step.id)).toEqual([
      'stop',
      'dropDatabase',
      'removeWorktree',
      'removeRef',
      'forget',
    ]);
    expect(plan.steps[3]).toEqual({
      id: 'removeRef',
      title: 'Delete the fetched ref refs/suite/sites/feature-x',
      argv: ['git', 'update-ref', '-d', '--', 'refs/suite/sites/feature-x'],
      network: false,
    });
    const local = withSite({ worktrees, commits: {} });
    expect(
      (await buildPlan({ kind: 'remove', siteId: local.siteId }, local.deps)).plan.steps.map((s) => s.id),
    ).toEqual(['stop', 'dropDatabase', 'removeWorktree', 'forget']);
  });

  it('drops nothing for a site whose run failed before its database step', async () => {
    const { deps, siteId } = withSite({ worktrees: [{ path: WORKTREE, head: SHA, branch: null }] }, null);
    const { plan } = await buildPlan({ kind: 'remove', siteId }, deps);
    expect(plan.steps[1]).toMatchObject({ id: 'dropDatabase', argv: null });
    expect(plan.database).toBeNull();
  });

  it('asks for the branch’s name before forcing out a dirty worktree', async () => {
    const { deps, siteId } = withSite({
      dirty: true,
      worktrees: [{ path: WORKTREE, head: SHA, branch: null }],
    });
    const { plan } = await buildPlan({ kind: 'remove', siteId }, deps);
    expect(plan.steps[2]?.argv).toEqual(['git', 'worktree', 'remove', '--force', '--', WORKTREE]);
    expect(plan.warnings).toEqual(['dirtyWorktree']);
    expect(plan.approval.typedText).toBe('feature-x');
  });

  it('finds the repository through the main site when the worktree is in sites.worktreesFolder', async () => {
    const context = setup();
    const main = context.store.sites.insert({
      ...branchSite(context.projectId),
      rootPath: ROOT,
      branch: null,
    });
    const worktree = path.join('/elsewhere', 'trees', 'shop.worktrees', 'feature-x');
    const record = branchSite(context.projectId, null);
    const site = context.store.sites.insert({
      ...record,
      rootPath: worktree,
      branch: { ...record.branch!, mainSiteId: main.id, worktreePath: worktree },
    });
    const { job } = await buildPlan({ kind: 'remove', siteId: site.id }, context.deps);
    expect(job.repository).toBe(ROOT);
    expect(job.worktree).toBe(worktree);
  });

  it('keeps a database named like the main one, and a folder git doesn’t list as its worktree', async () => {
    const { deps, siteId, files } = withSite({ worktrees: [] });
    files.set(path.join(ROOT, '.env'), 'DB_CONNECTION=mysql\nDB_DATABASE=shop_feature_x\n');
    const { plan } = await buildPlan({ kind: 'remove', siteId }, deps);
    expect(plan.steps[1]).toMatchObject({
      id: 'dropDatabase',
      argv: null,
      title: expect.stringContaining('kept') as string,
    });
    expect(plan.steps[2]).toMatchObject({ id: 'removeWorktree', argv: null });
    expect(plan.database?.statements).toEqual([]);
  });
});

// Review Phase 2 plan §1.2 item 1 and the local sites design §9.2: update moves a running branch site to a new head and
// keeps its database: fetch (pinned to the commit reviewed), check that commit out in the site's worktree, install again
// where a lockfile changed, migrate (never seed), build, restart. Someone else's code is updated only to a pinned commit,
// and its .env, which its first run wrote without the main checkout's secrets, is left as it is.
describe('an update plan', () => {
  const NEW = 'c'.repeat(40);
  const PULL = { name: 'pr-7', slug: 'pr-7', ref: 'refs/pull/7/head' };
  const pinned = (extra: Partial<BranchPullRequest> = {}): BranchPullRequest => ({
    number: 7,
    author: 'ana',
    fork: false,
    headSha: NEW,
    ...extra,
  });
  const forkEnv = `${sqliteEnv}MAIL_PASSWORD=hunter2\nAPP_KEY=base64:main\n`;

  /** A branch site of shop, its worktree registered with git and holding a Laravel app with both lockfiles. */
  function updating(
    options: Options = {},
    branch: Partial<SiteBranch> = {},
    worktreeEnv = 'APP_NAME=shop\n',
  ) {
    const context = setup({ worktrees: [{ path: WORKTREE, head: SHA, branch: null }], ...options });
    context.store.connections.save(connectionConfig({ id: 'db-1', engine: 'mysql', name: 'shop-local' }));
    context.files.set(WORKTREE, '');
    for (const file of ['composer.json', 'package-lock.json', 'database/seeders/DatabaseSeeder.php'])
      context.files.set(path.join(WORKTREE, file), '');
    context.files.set(path.join(WORKTREE, '.env'), worktreeEnv);
    const record = branchSite(context.projectId);
    const site = context.store.sites.insert({ ...record, branch: { ...record.branch!, ...branch } });
    return { ...context, siteId: site.id };
  }

  const update = (siteId: string, pullRequest?: BranchPullRequest) =>
    ({ kind: 'update', siteId, ...(pullRequest ? { pullRequest } : {}) }) as const;

  it("moves a pull request's site to the head reviewed: fetch, check out, install, migrate, build, restart", async () => {
    const { deps, siteId } = updating({}, PULL);
    const { plan, job } = await buildPlan(update(siteId, pinned()), deps);
    expect(plan.kind).toBe('update');
    expect(plan.steps.map((step) => step.id)).toEqual([
      'fetch',
      'checkout',
      'vendor',
      'nodeModules',
      'migrate',
      'build.1',
      'restart',
    ]);
    expect(plan.steps[0]).toEqual({
      id: 'fetch',
      title: 'Fetch refs/pull/7/head from origin',
      argv: [
        'git',
        'fetch',
        '--no-tags',
        '--no-recurse-submodules',
        '--',
        'origin',
        '+refs/pull/7/head:refs/suite/sites/pr-7',
      ],
      network: true,
    });
    // The commit after `--`: git switch reads it as a commit, never as an option or a path.
    expect(plan.steps[1]).toEqual({
      id: 'checkout',
      title: `Check out the new commit in ${WORKTREE}`,
      argv: ['git', 'switch', '--detach', '--no-recurse-submodules', '--', 'refs/suite/sites/pr-7'],
      network: false,
    });
    expect(job.steps[0]).toMatchObject({ do: 'fetch', expected: NEW });
    // What the checkout keeps (the branch's .env) and what the plan read of the commit, which the run checks again.
    expect(job.steps[1]).toEqual({
      id: 'checkout',
      do: 'checkout',
      commit: 'refs/suite/sites/pr-7',
      keep: [path.join(WORKTREE, '.env')],
      facts: { laravel: true, packageManager: 'npm', vite: true, composer: true, jsLock: true },
    });
    expect(plan.steps[2]).toEqual({
      id: 'vendor',
      title: 'Install vendor again if composer.lock changed',
      argv: ['/usr/bin/php', 'composer', 'install', '--no-interaction'],
      network: true,
    });
    expect(plan.steps[3]?.argv).toEqual(['npm', 'ci']);
    expect(plan.steps.find((step) => step.id === 'migrate')?.argv).toEqual([
      '/usr/bin/php',
      'artisan',
      'migrate',
      '--force',
    ]);
    expect(plan.steps.at(-1)).toEqual({
      id: 'restart',
      title: 'Restart the branch site',
      argv: null,
      network: false,
    });
    expect(plan.head).toEqual({ ref: 'refs/pull/7/head', sha: NEW });
    expect(plan.pullRequest).toEqual(pinned());
    // The branch database is kept: no SQL, and its .env is left as it is.
    expect(plan.database).toEqual({
      engine: 'mysql',
      name: 'shop_feature_x',
      connectionId: 'db-1',
      statements: [],
      confirmation: null,
    });
    expect(plan.env).toEqual([]);
    expect(job.steps.map((step) => step.do)).not.toContain('env');
    expect(plan.approval).toEqual({ riskClass: 'execute', rung: 'allow', typedText: null });
    expect(plan.warnings).toEqual(['noRouter']);
  });

  it('checks a local branch out at its commit now, and fetches again a branch its first run fetched', async () => {
    const local = updating({ commits: { 'refs/heads/feature-x': NEW } });
    const { plan } = await buildPlan(update(local.siteId), local.deps);
    expect(plan.steps.slice(0, 2).map((step) => step.id)).toEqual(['checkout', 'vendor']);
    expect(plan.steps[0]?.argv).toEqual(['git', 'switch', '--detach', '--no-recurse-submodules', '--', NEW]);
    expect(plan.head).toEqual({ ref: 'refs/heads/feature-x', sha: NEW });

    const fetched = updating({ commits: { 'refs/heads/feature-x': SHA, 'refs/suite/sites/feature-x': SHA } });
    const again = await buildPlan(update(fetched.siteId), fetched.deps);
    expect(again.plan.steps[0]).toMatchObject({
      id: 'fetch',
      argv: expect.arrayContaining(['+refs/heads/feature-x:refs/suite/sites/feature-x']) as string[],
    });
    expect(again.plan.head).toEqual({ ref: 'refs/heads/feature-x', sha: null });
  });

  it('migrates a SQLite branch database too, never seeds, and runs only the recipe’s build again', async () => {
    const file: ProjectFile = {
      version: 1,
      environments: [LOCAL],
      sites: {
        branch: { setup: [['{php}', 'artisan', 'storage:link']], build: [['{pm}', 'run', 'build:branch']] },
      },
    };
    const { deps, siteId, store } = updating({ file }, PULL);
    store.sites.update(siteId, {
      branch: { ...store.sites.get(siteId)!.branch!, database: branchSite('p', 'sqlite').branch!.database },
    });
    const { plan, job } = await buildPlan(update(siteId, pinned()), deps);
    expect(plan.steps.map((step) => step.id)).toEqual([
      'fetch',
      'checkout',
      'vendor',
      'nodeModules',
      'migrate',
      'build.1',
      'restart',
    ]);
    expect(job.recipeLines).toEqual(["'{pm}' run build:branch"]);
    expect(job.processLines).toEqual([]);
  });

  it("updates someone else's code only to the commit reviewed, and says its secrets stay withheld", async () => {
    const withheld = 'APP_NAME=shop\nMAIL_PASSWORD=\nAPP_KEY=base64:fresh\n';
    const { deps, siteId } = updating({ env: forkEnv }, PULL, withheld);
    const { plan, job } = await buildPlan(update(siteId, pinned({ author: 'bob', fork: true })), deps);
    expect(plan.warnings).toEqual(expect.arrayContaining(['fork', 'secretsWithheld']));
    expect(plan.env).toEqual([]);
    expect(job.steps.map((step) => step.do)).not.toContain('env');
    expect(job.steps[0]).toMatchObject({ do: 'fetch', expected: NEW });

    // Without a pinned commit (a link, a typed #7, or a fork that names none), nothing says which code would run.
    for (const pullRequest of [undefined, pinned({ fork: true, headSha: undefined })])
      await expect(buildPlan(update(siteId, pullRequest), deps)).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        message: 'Update someone else’s pull request from its review, which pins the commit you tested',
      });
    // The same repository's pull request may follow its head.
    const unpinned = await buildPlan(update(siteId, pinned({ headSha: undefined })), deps);
    expect(unpinned.job.steps[0]).toMatchObject({ do: 'fetch', expected: null });
    expect(unpinned.plan.warnings).not.toContain('fork');
  });

  it("refuses to run someone else's code on a .env that holds the main checkout's secrets", async () => {
    for (const worktreeEnv of ['MAIL_PASSWORD=hunter2\n', 'APP_KEY=base64:main\n']) {
      const { deps, siteId } = updating({ env: forkEnv }, PULL, worktreeEnv);
      await expect(
        buildPlan(update(siteId, pinned({ author: 'bob', fork: true })), deps),
        worktreeEnv,
      ).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        message:
          'pr-7’s .env holds secrets from the main checkout’s: remove the branch site and run it again',
      });
    }
  });

  it('refuses a pull request the site doesn’t run, a site that isn’t a branch’s, and a worktree git doesn’t list', async () => {
    const pull = updating({}, PULL);
    await expect(buildPlan(update(pull.siteId, pinned({ number: 8 })), pull.deps)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    const local = updating();
    await expect(buildPlan(update(local.siteId, pinned()), local.deps)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    const main = updating();
    const site = main.store.sites.insert({ ...branchSite(main.projectId), rootPath: ROOT, branch: null });
    await expect(buildPlan(update(site.id), main.deps)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(buildPlan(update('nope'), main.deps)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const unlisted = updating({ worktrees: [] });
    await expect(buildPlan(update(unlisted.siteId), unlisted.deps)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    const gone = updating();
    gone.files.delete(WORKTREE);
    await expect(buildPlan(update(gone.siteId), gone.deps)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('warns about uncommitted changes, which git keeps or refuses to overwrite', async () => {
    const { deps, siteId } = updating({ dirty: true });
    const { plan } = await buildPlan(update(siteId), deps);
    expect(plan.warnings).toContain('dirtyWorktree');
    expect(plan.approval.typedText).toBeNull();
  });

  it('reads what to install and build from the commit it moves to, not the worktree’s files', async () => {
    const pnpmApp = { '': [tracked('package.json'), tracked('pnpm-lock.yaml')] };
    const local = updating({
      commits: { 'refs/heads/feature-x': NEW },
      tree: { [NEW]: pnpmApp },
      blobs: { [`${NEW}:package.json`]: VITE_PACKAGE },
    });
    const { plan, job } = await buildPlan(update(local.siteId), local.deps);
    expect(plan.steps.map((step) => step.id)).toEqual(['checkout', 'nodeModules', 'build.1', 'restart']);
    expect(plan.steps[1]?.argv).toEqual(['pnpm', 'install', '--frozen-lockfile']);
    expect(plan.steps[2]?.argv).toEqual(['pnpm', 'run', 'build']);
    expect(job.pm).toBe('pnpm');
    expect(job.steps[0]).toMatchObject({
      do: 'checkout',
      facts: { laravel: false, packageManager: 'pnpm', vite: true, composer: false, jsLock: true },
    });

    // A pull request's head that the repository has already (fetched before) is read the same way.
    const fetched = updating(
      { commits: { [NEW]: NEW }, tree: { [NEW]: pnpmApp }, blobs: { [`${NEW}:package.json`]: VITE_PACKAGE } },
      PULL,
    );
    expect((await buildPlan(update(fetched.siteId, pinned()), fetched.deps)).job.pm).toBe('pnpm');
    // One the repository hasn't got yet is planned from the worktree's commit: the run refuses it if it differs.
    const pending = updating({ tree: { [NEW]: pnpmApp } }, PULL);
    expect((await buildPlan(update(pending.siteId, pinned()), pending.deps)).job.steps[1]).toMatchObject({
      do: 'checkout',
      facts: { laravel: true, packageManager: 'npm' },
    });
  });

  it('keeps the database as it is whatever the recipe says now: migrated, never seeded, created or copied', async () => {
    const recipe = (database: 'empty' | 'copy'): ProjectFile => ({
      version: 1,
      environments: [LOCAL],
      sites: { branch: { database } },
    });
    for (const database of ['empty', 'copy'] as const) {
      const { deps, siteId, store } = updating({ file: recipe(database) }, PULL);
      store.sites.update(siteId, {
        branch: { ...store.sites.get(siteId)!.branch!, database: branchSite('p', 'sqlite').branch!.database },
      });
      const { plan, job } = await buildPlan(update(siteId, pinned()), deps);
      expect(
        plan.steps.map((step) => step.id),
        database,
      ).toContain('migrate');
      expect(job.database, database).toMatchObject({ mode: 'migrate', copyFrom: null });
      // The checkout keeps the SQLite file too.
      expect(job.steps[1], database).toMatchObject({
        keep: [path.join(WORKTREE, '.env'), path.join(WORKTREE, 'database', 'database.sqlite')],
      });
    }
  });

  it('refuses a .env or SQLite file that isn’t a regular file in the worktree (review of #305)', async () => {
    const sqlite = path.join(WORKTREE, 'database', 'database.sqlite');
    const withSqlite = (options: Options) => {
      const context = updating(options, PULL);
      context.files.set(sqlite, '');
      context.store.sites.update(context.siteId, {
        branch: {
          ...context.store.sites.get(context.siteId)!.branch!,
          database: branchSite('p', 'sqlite').branch!.database,
        },
      });
      return context;
    };
    const refusals: [Options, string][] = [
      [{ links: [path.join(WORKTREE, '.env')] }, '.env'],
      [{ links: [sqlite] }, 'SQLite file'],
      [{ realpaths: { [path.join(WORKTREE, 'database')]: '/code/shop/database' } }, 'SQLite file'],
    ];
    for (const [options, what] of refusals) {
      const { deps, siteId } = withSqlite(options);
      await expect(buildPlan(update(siteId, pinned()), deps), what).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        message: `pr-7’s ${what} isn’t a regular file in its worktree: remove the branch site and run it again`,
      });
    }
    // A SQLite file that isn't there yet is no reason to refuse.
    const missing = updating({}, PULL);
    missing.store.sites.update(missing.siteId, {
      branch: {
        ...missing.store.sites.get(missing.siteId)!.branch!,
        database: branchSite('p', 'sqlite').branch!.database,
      },
    });
    await expect(buildPlan(update(missing.siteId, pinned()), missing.deps)).resolves.toBeDefined();
  });

  it('asks for the branch’s name before running someone else’s code over uncommitted changes', async () => {
    const { deps, siteId } = updating({ dirty: true, env: forkEnv }, PULL);
    const { plan } = await buildPlan(update(siteId, pinned({ author: 'bob', fork: true })), deps);
    expect(plan.warnings).toEqual(expect.arrayContaining(['dirtyWorktree', 'fork']));
    expect(plan.approval.typedText).toBe('feature-x');
  });

  it('lists the recipe’s processes in main’s box, so a fork with no build of its own still asks', async () => {
    const file: ProjectFile = {
      version: 1,
      environments: [LOCAL],
      sites: { processes: { horizon: { run: ['{php}', 'artisan', 'horizon'] } } },
    };
    const { deps, siteId } = updating({ file, env: forkEnv }, PULL);
    const { job } = await buildPlan(update(siteId, pinned({ author: 'bob', fork: true })), deps);
    expect(job.recipeLines).toEqual(["horizon: '{php}' artisan horizon"]);
    expect(job.processLines).toEqual(["horizon: '{php}' artisan horizon"]);
  });

  it('refuses a branch site whose worktree is the repository’s main checkout', async () => {
    const context = updating(
      { worktrees: [{ path: ROOT, head: SHA, branch: 'refs/heads/main' }] },
      { worktreePath: ROOT },
    );
    context.files.set(ROOT, '');
    const main = context.store.sites.insert({
      ...branchSite(context.projectId),
      name: 'shop',
      slug: 'shop',
      rootPath: ROOT,
      branch: null,
    });
    context.store.sites.update(context.siteId, {
      branch: { ...context.store.sites.get(context.siteId)!.branch!, mainSiteId: main.id },
    });
    await expect(buildPlan(update(context.siteId), context.deps)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      message: `${ROOT} is the repository’s main checkout`,
    });
  });

  it('has another id for another commit reviewed', async () => {
    const { deps, siteId } = updating({}, PULL);
    const first = await buildPlan(update(siteId, pinned()), deps);
    expect((await buildPlan(update(siteId, pinned()), deps)).plan.planId).toBe(first.plan.planId);
    expect((await buildPlan(update(siteId, pinned({ headSha: 'd'.repeat(40) })), deps)).plan.planId).not.toBe(
      first.plan.planId,
    );
  });
});

describe('branch databases through the snapshot engine (WP 13.19d)', () => {
  const link = (
    store: ReturnType<typeof setup>['store'],
    projectId: string,
    engine: 'mysql' | 'postgres',
  ) => {
    store.connections.save(connectionConfig({ id: 'db-1', engine, name: 'shop-local' }));
    store.projectLinks.add({
      projectId,
      environmentKey: 'local',
      applet: 'database',
      kind: 'connection',
      targetId: 'db-1',
    });
  };
  const snapshot = (patch: Partial<Snapshot>): Snapshot => ({
    id: '0192f3a4-7b2c-4d4e-8f90-00000000000a',
    kind: 'restorable',
    engine: 'mysql',
    connectionId: 'db-1',
    database: 'shop_feature_x',
    method: 'dump',
    label: null,
    origin: 'seeded',
    siteId: null,
    bytes: 1024,
    createdAt: '2026-10-28T10:00:00.000Z',
    ...patch,
  });

  it('copies the main MySQL database into the branch’s as one unmasked clone, bound to the steps shown', async () => {
    const { deps, store, projectId, engine } = setup({ env: mysqlEnv });
    link(store, projectId, 'mysql');
    const ids = new Map<string, string>();

    const { plan, job } = await buildPlan(create(projectId, { database: 'copy' }), deps, ids);

    expect(plan.steps.map((step) => step.id)).toEqual([
      'worktree',
      'env',
      'vendor',
      'nodeModules',
      'copyDatabase',
      'migrate',
      'build.1',
      'start',
    ]);
    expect(engine).toHaveLength(1);
    const [{ action, newId }] = engine as [{ action: SnapshotAction; newId: string }];
    expect(action).toEqual({
      action: 'clone',
      from: { connectionId: 'db-1', database: 'shop' },
      into: { connectionId: 'db-1', database: 'shop_feature_x' },
      masking: 'none',
    });
    expect(plan.database?.statements).toEqual([
      `CREATE DATABASE \`w_${newId.slice(0, 8)}\``,
      `-- Load it: mysql w_${newId.slice(0, 8)}`,
    ]);
    expect(job.steps.find((step) => step.id === 'copyDatabase')).toMatchObject({
      engine: { action, newId, steps: enginePlan(action, newId).steps, confirm: false },
    });
    // The same ids build the same plan; others build another, so a run binds to the steps shown.
    expect((await buildPlan(create(projectId, { database: 'copy' }), deps, ids)).plan.planId).toBe(
      plan.planId,
    );
    expect((await buildPlan(create(projectId, { database: 'copy' }), deps)).plan.planId).not.toBe(
      plan.planId,
    );
  });

  it('shows the gate’s answer for the clone, asking for its name when it says so', async () => {
    const { deps, store, projectId } = setup({
      env: mysqlEnv,
      engine: (action, newId) => ({ ...enginePlan(action, newId), confirmation: gate(true) }),
    });
    link(store, projectId, 'mysql');
    const { plan, job } = await buildPlan(create(projectId, { database: 'copy' }), deps);
    expect(plan.database?.confirmation).toMatchObject({ requireTypedName: true });
    expect(plan.approval.typedText).toBe('shop-local');
    expect(job.steps.find((step) => step.id === 'copyDatabase')).toMatchObject({ engine: { confirm: true } });
  });

  it('refuses to copy a main database the .env doesn’t name', async () => {
    const { deps, store, projectId } = setup({ env: 'DB_CONNECTION=pgsql\n' });
    link(store, projectId, 'postgres');
    await expect(buildPlan(create(projectId, { database: 'copy' }), deps)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });

  it('takes a seeded snapshot after seeding a MySQL or Postgres branch, never a SQLite one', async () => {
    const mysql = setup({ env: mysqlEnv });
    link(mysql.store, mysql.projectId, 'mysql');
    const { plan } = await buildPlan(create(mysql.projectId), mysql.deps);
    const ids = plan.steps.map((step) => step.id);
    expect(ids.slice(ids.indexOf('seed'), ids.indexOf('seed') + 2)).toEqual(['seed', 'snapshot']);
    expect(plan.steps.find((step) => step.id === 'snapshot')?.title).toMatch(/shop_feature_x/);

    const sqlite = setup();
    expect(
      (await buildPlan(create(sqlite.projectId), sqlite.deps)).plan.steps.map((step) => step.id),
    ).not.toContain('snapshot');
  });

  describe('Reset to clean state', () => {
    function branch(options: Options = {}) {
      const context = setup({ env: mysqlEnv, ...options });
      link(context.store, context.projectId, 'mysql');
      context.files.set(WORKTREE, '');
      context.files.set(path.join(WORKTREE, 'database', 'seeders', 'DatabaseSeeder.php'), '');
      const site = context.store.sites.insert(branchSite(context.projectId));
      return { ...context, siteId: site.id };
    }
    const NEWER = '0192f3a4-7b2c-4d4e-8f90-00000000000b';

    it('asks for the database’s name typed before a restore or a copy replaces it (review of #392, B2)', async () => {
      const replacing = (action: SnapshotAction, newId: string) => ({
        ...enginePlan(action, newId),
        target: {
          connectionName: 'shop-local',
          database: 'shop_feature_x',
          environment: 'local' as const,
          replaced: true,
        },
      });
      const restore = branch({ seededWith: { [NEWER]: 'digest-now' }, engine: replacing });
      restore.deps.snapshots.list = () => [snapshot({ id: NEWER, siteId: restore.siteId })];
      expect(
        (await buildPlan({ kind: 'resetDatabase', siteId: restore.siteId }, restore.deps)).plan.approval,
      ).toMatchObject({
        riskClass: 'destructive',
        typedText: 'shop_feature_x',
      });
      const copy = branch({
        engine: replacing,
        file: { version: 1, name: 'shop', sites: { branch: { database: 'copy' } } } as unknown as ProjectFile,
      });
      expect(
        (await buildPlan({ kind: 'resetDatabase', siteId: copy.siteId }, copy.deps)).plan.approval.typedText,
      ).toBe('shop_feature_x');
    });

    it('never copies the main database for someone else’s code: a pull request’s reset seeds (review of #392, B1)', async () => {
      const recipe = {
        version: 1,
        name: 'shop',
        sites: { branch: { database: 'copy' } },
      } as unknown as ProjectFile;
      const mysql = branch({ file: recipe });
      const record = mysql.store.sites.get(mysql.siteId)!;
      mysql.store.sites.update(mysql.siteId, { branch: { ...record.branch!, ref: 'refs/pull/7/head' } });
      const { plan, job } = await buildPlan({ kind: 'resetDatabase', siteId: mysql.siteId }, mysql.deps);
      expect(mysql.engine).toEqual([]);
      expect(plan.steps.map((step) => step.id)).toEqual([
        'stop',
        'database',
        'migrate',
        'seed',
        'snapshot',
        'start',
      ]);
      expect(job.database).toMatchObject({ mode: 'seed', copyFrom: null });

      const sqlite = setup({ file: recipe });
      sqlite.files.set(WORKTREE, '');
      const site = sqlite.store.sites.insert(branchSite(sqlite.projectId, 'sqlite'));
      sqlite.store.sites.update(site.id, {
        branch: { ...site.branch!, ref: 'refs/merge-requests/7/head' },
      });
      const reset = await buildPlan({ kind: 'resetDatabase', siteId: site.id }, sqlite.deps);
      expect(reset.job.database).toMatchObject({ mode: 'seed', copyFrom: null });
    });

    it('removes the older automatic snapshots first, as shown, so the new seeded one never waits on the gate (#392, 4)', async () => {
      const { deps, siteId, engine } = branch({ autoKeep: 3 });
      deps.snapshots.list = () => [
        snapshot({ id: NEWER, siteId, createdAt: '2026-10-28T10:00:00.000Z' }),
        snapshot({
          id: '0192f3a4-7b2c-4d4e-8f90-00000000000c',
          siteId,
          createdAt: '2026-10-27T10:00:00.000Z',
        }),
        snapshot({
          id: '0192f3a4-7b2c-4d4e-8f90-00000000000d',
          siteId,
          createdAt: '2026-10-26T10:00:00.000Z',
        }),
        snapshot({ id: '0192f3a4-7b2c-4d4e-8f90-00000000000e', siteId, origin: 'user' }),
      ];
      const { plan } = await buildPlan({ kind: 'resetDatabase', siteId }, deps);
      expect(plan.steps.map((step) => step.id)).toEqual([
        'stop',
        'database',
        'migrate',
        'seed',
        'removeSnapshots',
        'snapshot',
        'start',
      ]);
      // The newest autoKeep − 1 stay, so the new one makes autoKeep: only the oldest seeded one goes.
      expect(engine.map((call) => call.action)).toEqual([
        { action: 'remove', snapshotId: '0192f3a4-7b2c-4d4e-8f90-00000000000d' },
      ]);
    });

    it('restores the newest seeded snapshot while the migrations are the ones it was seeded with', async () => {
      const { deps, siteId, engine } = branch({ seededWith: { [NEWER]: 'digest-now' } });
      deps.snapshots.list = () => [
        snapshot({ siteId, createdAt: '2026-10-27T10:00:00.000Z' }),
        snapshot({ id: NEWER, siteId }),
        snapshot({ id: '0192f3a4-7b2c-4d4e-8f90-00000000000c', siteId, origin: 'user' }),
      ];

      const { plan, job } = await buildPlan({ kind: 'resetDatabase', siteId }, deps);

      expect(plan.steps.map((step) => step.id)).toEqual(['stop', 'restoreSeeded', 'start']);
      expect(plan.steps[1]?.title).toMatch(/seeded snapshot/i);
      expect(engine.map((call) => call.action)).toEqual([
        { action: 'restore', snapshotId: NEWER, into: { connectionId: 'db-1', database: 'shop_feature_x' } },
      ]);
      expect(job.steps[1]).toMatchObject({ engine: { action: { action: 'restore', snapshotId: NEWER } } });
      expect(plan.approval.riskClass).toBe('destructive');
    });

    it('migrates and seeds again, then snapshots, once the migrations have changed or no seeded snapshot is there', async () => {
      for (const options of [{ seededWith: { [NEWER]: 'digest-then' } }, {}, { migrations: null }]) {
        const { deps, siteId, engine } = branch(options);
        deps.snapshots.list = () => [snapshot({ id: NEWER, siteId })];
        const { plan } = await buildPlan({ kind: 'resetDatabase', siteId }, deps);
        expect(plan.steps.map((step) => step.id)).toEqual([
          'stop',
          'database',
          'migrate',
          'seed',
          'snapshot',
          'start',
        ]);
        expect(engine).toEqual([]);
      }
    });

    it('copies the main database again for a branch whose recipe copies it', async () => {
      const { deps, siteId, engine } = branch({
        file: { version: 1, name: 'shop', sites: { branch: { database: 'copy' } } } as unknown as ProjectFile,
      });
      const { plan } = await buildPlan({ kind: 'resetDatabase', siteId }, deps);
      expect(plan.steps.map((step) => step.id)).toEqual(['stop', 'copyDatabase', 'migrate', 'start']);
      expect(engine.map((call) => call.action)).toEqual([
        {
          action: 'clone',
          from: { connectionId: 'db-1', database: 'shop' },
          into: { connectionId: 'db-1', database: 'shop_feature_x' },
          masking: 'none',
        },
      ]);
    });

    it('never restores into or copies onto the main database', async () => {
      const { deps, store, siteId } = branch();
      const record = store.sites.get(siteId)!;
      store.sites.update(siteId, {
        branch: { ...record.branch!, database: { ...record.branch!.database!, name: 'shop' } },
      });
      deps.snapshots.list = () => [snapshot({ id: NEWER, siteId, database: 'shop' })];
      await expect(buildPlan({ kind: 'resetDatabase', siteId }, deps)).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      });
    });
  });

  it('refuses to copy the main database onto a branch database that exists already (review of #392, B2)', async () => {
    const { deps, store, projectId } = setup({
      env: mysqlEnv,
      engine: (action, newId) => ({
        ...enginePlan(action, newId),
        target: {
          connectionName: 'shop-local',
          database: 'shop_feature_x',
          environment: 'local',
          replaced: true,
        },
      }),
    });
    link(store, projectId, 'mysql');
    await expect(buildPlan(create(projectId, { database: 'copy' }), deps)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'targetExists' },
    });
  });

  it('removes a branch site whose snapshots’ connection is gone, keeping those snapshots (review of #392, B3)', async () => {
    const context = setup({
      env: mysqlEnv,
      worktrees: [{ path: WORKTREE, head: SHA, branch: null }],
      engine: () => {
        throw suiteError('NOT_FOUND', 'Connection db-1 not found');
      },
    });
    context.files.set(WORKTREE, '');
    const site = context.store.sites.insert(branchSite(context.projectId));
    context.deps.snapshots.list = () => [snapshot({ siteId: site.id })];

    const { plan, job } = await buildPlan({ kind: 'remove', siteId: site.id }, context.deps);

    const step = plan.steps.find((each) => each.id === 'removeSnapshots');
    expect(step?.title).toMatch(/kept/i);
    expect(job.steps.find((each) => each.id === 'removeSnapshots')).toMatchObject({ runs: [] });
    expect(plan.steps.map((each) => each.id)).toContain('forget');
  });

  it('removes the branch site’s snapshots with it, each as the engine plans its removal', async () => {
    const context = setup({ env: mysqlEnv, worktrees: [{ path: WORKTREE, head: SHA, branch: null }] });
    link(context.store, context.projectId, 'mysql');
    context.files.set(WORKTREE, '');
    const site = context.store.sites.insert(branchSite(context.projectId));
    context.deps.snapshots.list = () => [snapshot({ siteId: site.id })];

    const { plan, job } = await buildPlan({ kind: 'remove', siteId: site.id }, context.deps);

    expect(plan.steps.map((step) => step.id)).toEqual([
      'stop',
      'dropDatabase',
      'removeSnapshots',
      'removeWorktree',
      'forget',
    ]);
    expect(context.engine.map((call) => call.action)).toEqual([
      { action: 'remove', snapshotId: '0192f3a4-7b2c-4d4e-8f90-00000000000a' },
    ]);
    expect(plan.database?.statements[0]).toBe('DROP DATABASE `shop_feature_x`');
    expect(plan.database?.statements.slice(1)).toHaveLength(2);
    expect(job.steps.find((step) => step.id === 'removeSnapshots')).toMatchObject({
      runs: [{ action: { action: 'remove' } }],
    });
  });
});
