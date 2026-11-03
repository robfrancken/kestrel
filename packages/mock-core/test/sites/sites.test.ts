import { brand } from '@suite/brand';
import { parseDeepLink, type CoreEvents } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { SITE_IDS } from '#mock-core/applets/sites/fixtures';
import { crashLoopNotice, openSiteLink } from '#mock-core/applets/sites/notices';
import { siteRecord } from '#mock-core/applets/sites/store';
import { memoryStorage, record, setup, until } from '../helpers';

// The sites applet in the mock (local sites design §12, "Mock core"; WP 13.1): the `sites` scenario, records and
// links, start and stop, logs and their routing, and the branch-run seam `review` builds against.

let teardown: (() => void) | null = null;
afterEach(() => {
  teardown?.();
  teardown = null;
});

function sites(scenario: 'sites' | 'projects' = 'sites', storage = memoryStorage()) {
  const env = setup({ scenario, storage });
  teardown = env.close;
  return env;
}

const SHOP_PROJECT = '0191f0a0-0000-7000-8000-00000000b001';

describe('the sites scenario', () => {
  it('seeds a running Laravel site, its branch site, a stopped plain PHP site and a crash loop', async () => {
    const { core } = sites();
    const list = await core.sites.list({ projectId: SHOP_PROJECT });
    expect(list.map((site) => site.name)).toEqual(['shop', 'feature-x', 'api', 'blog']);
    const shop = list[0]!;
    expect(shop).toMatchObject({
      kind: 'laravel',
      projectId: SHOP_PROJECT,
      environmentKey: 'local',
      branch: null,
    });
    expect(shop.processes.map((p) => [p.key, p.enabled])).toEqual([
      ['web', true],
      ['vite', true],
      ['queue', true],
      ['schedule', false],
      ['horizon', false], // from shop's project file (2.28.0)
    ]);
    expect(list[1]?.branch?.mainSiteId).toBe(SITE_IDS.shop);
    const api = async () => (await core.sites.get({ siteId: SITE_IDS.api })).runtime.processes.web;
    for (let i = 0; i < 400 && (await api())?.state !== 'crashed'; i += 1)
      await new Promise((resolve) => setTimeout(resolve, 10));
    expect(await api()).toMatchObject({ state: 'crashed', problem: 'crashLoop', restarts: 5 });
    const page = await core.sites.logs.read({ siteId: SITE_IDS.api, process: 'web' });
    expect(page.lines.at(-1)?.text).toContain('vendor/autoload.php');
    expect((await core.sites.get({ siteId: SITE_IDS.blog })).runtime.state).toBe('stopped');
    // UI clarity audit 2, item 24: the core's notification; api is outside a Project, so it has no link.
    const [crashed] = await core.notifications.list();
    expect(crashed).toMatchObject({
      applet: 'sites',
      level: 'error',
      title: 'api’s web process keeps crashing',
    });
    expect(crashed?.body).toContain('Logs tab');
    expect(crashed?.link).toBeNull();
  });

  it("links a crash loop to the crashing site's Logs tab, a branch site's own included (02 §5.bb)", () => {
    const { mock } = sites();
    const payload = (siteId: string) => {
      const link = crashLoopNotice(mock.state, siteRecord(mock.state, siteId), 'web').link;
      return link === null ? null : parseDeepLink(link, brand.executableName).payload;
    };
    expect(payload(SITE_IDS.shop)).toEqual({ tab: 'logs' });
    expect(payload(SITE_IDS.featureX)).toEqual({ siteId: SITE_IDS.featureX, tab: 'logs' });
    expect(payload(SITE_IDS.api)).toBeNull();
  });

  it("links to a site's view by its Project environment, naming a branch site and the tab asked for (02 §5.bb)", () => {
    const { mock } = sites();
    const payload = (siteId: string, tab?: 'logs') =>
      parseDeepLink(openSiteLink(mock.state, siteRecord(mock.state, siteId), tab) ?? '', brand.executableName)
        .payload;
    expect(payload(SITE_IDS.shop)).toEqual({});
    expect(payload(SITE_IDS.shop, 'logs')).toEqual({ tab: 'logs' });
    expect(payload(SITE_IDS.featureX, 'logs')).toEqual({ siteId: SITE_IDS.featureX, tab: 'logs' });
    expect(openSiteLink(mock.state, siteRecord(mock.state, SITE_IDS.api))).toBeNull();
  });

  it('lists a wrapper PHP that is never usable, and links the main site to the Project', async () => {
    const { core } = sites();
    const { php } = await core.sites.runtimes({});
    expect(php.find((runtime) => runtime.wrapper === 'lerd')).toMatchObject({ usable: false });
    const resolved = await core.projects.resolve({ projectId: SHOP_PROJECT, environmentKey: 'local' });
    expect(resolved?.links.some((link) => link.applet === 'sites' && link.targetId === SITE_IDS.shop)).toBe(
      true,
    );
  });
});

describe('records', () => {
  it('creates a site with ports from sites.basePort, links it, and forgets it on remove', async () => {
    const { core, mock } = sites('projects');
    const seen = record(core, ['sites.changed', 'projects.changed']);
    const site = await core.sites.create({ rootPath: '/Users/dev/Code/shop', projectId: SHOP_PROJECT });
    expect(site.processes.filter((p) => p.preferredPort !== null).map((p) => p.preferredPort)).toEqual([
      8200, 8201,
    ]);
    expect(seen.map((s) => s.name)).toEqual(['projects.changed', 'sites.changed']);
    await expect(core.sites.create({ rootPath: '/Users/dev/Code/shop' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    await core.sites.remove({ siteId: site.id });
    await expect(core.sites.get({ siteId: site.id })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(mock.state.projectLinks.some((link) => link.targetId === site.id)).toBe(false);
  });

  it('refuses an environment that is not local, development or testing', async () => {
    const { core } = sites('projects');
    await expect(
      core.sites.create({
        rootPath: '/Users/dev/Code/shop',
        projectId: SHOP_PROJECT,
        environmentKey: 'production',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'notLocalEnvironment' } });
  });

  it('keeps records across a reload, stopped', async () => {
    const storage = memoryStorage();
    const first = sites('projects', storage);
    const site = await first.core.sites.create({ rootPath: '/Users/dev/Code/blog', name: 'Blog' });
    first.close();
    const { core } = sites('projects', storage);
    expect(await core.sites.get({ siteId: site.id })).toMatchObject({ name: 'Blog', slug: 'blog' });
  });
});

describe('start and stop', () => {
  it('starts, becomes running on its port, serves the URL, and stops', async () => {
    const { core } = sites('projects');
    const states: CoreEvents['sites.state'][] = [];
    core.on('sites.state', (payload) => states.push(payload));
    const site = await core.sites.create({ rootPath: '/Users/dev/Code/blog' });
    const runtime = await core.sites.start({ siteId: site.id });
    expect(runtime.processes.web).toMatchObject({ state: 'starting', port: 8200 });
    await until(() => states.some((s) => s.runtime.state === 'running'));
    // Through the router since 2.28.0 (local sites design §7.2), with the direct URL beside it.
    expect(await core.sites.get({ siteId: site.id })).toMatchObject({
      url: 'http://blog.localhost:8180',
      directUrl: 'http://127.0.0.1:8200',
    });
    await core.sites.stop({ siteId: site.id });
    const stopped = await core.sites.get({ siteId: site.id });
    expect(stopped).toMatchObject({ url: null, runtime: { state: 'stopped' } });
  });

  it('moves to the next free port when another site holds it', async () => {
    const { core } = sites('projects');
    const blog = await core.sites.create({ rootPath: '/Users/dev/Code/blog' });
    await core.sites.update({ siteId: blog.id, patch: { processes: { web: { preferredPort: 8500 } } } });
    const shop = await core.sites.create({ rootPath: '/Users/dev/Code/shop' });
    await core.sites.update({ siteId: shop.id, patch: { processes: { web: { preferredPort: 8500 } } } });
    await core.sites.start({ siteId: blog.id });
    const runtime = await core.sites.start({ siteId: shop.id, process: 'web' });
    expect(runtime.processes.web?.port).toBe(8501);
    const page = await core.sites.logs.read({ siteId: shop.id, process: 'web' });
    expect(page.lines.map((l) => l.text)).toContain('Port 8500 was busy; using 8501');
  });

  it('keeps a preferred port when sites.basePort changes, and knows only its own processes', async () => {
    const { core } = sites('projects');
    const site = await core.sites.create({ rootPath: '/Users/dev/Code/blog' });
    await core.settings.set({ key: 'sites.basePort', value: 8300 });
    expect((await core.sites.get({ siteId: site.id })).processes[0]?.preferredPort).toBe(8200);
    await expect(core.sites.start({ siteId: site.id, process: 'nope' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
});

describe('logs', () => {
  it('sends lines only to the windows that follow, and says reset after a clear', async () => {
    const { core, mock } = sites('projects');
    const other = mock.createClient({ windowId: 'w2', validateResults: true });
    const mine: CoreEvents['sites.log'][] = [];
    const theirs: CoreEvents['sites.log'][] = [];
    core.on('sites.log', (payload) => mine.push(payload));
    other.on('sites.log', (payload) => theirs.push(payload));
    const site = await core.sites.create({ rootPath: '/Users/dev/Code/blog' });
    await core.sites.logs.follow({ siteId: site.id, process: 'web' });
    await core.sites.start({ siteId: site.id });
    await until(() => mine.length > 0);
    expect(theirs).toEqual([]);
    await core.sites.logs.clear({ siteId: site.id, process: 'web' });
    expect(mine.at(-1)).toMatchObject({ lines: [], end: 0, reset: true });
    await core.sites.logs.unfollow({ siteId: site.id, process: 'web' });
  });

  it('pages backwards with before', async () => {
    const { core } = sites('projects');
    const site = await core.sites.create({ rootPath: '/Users/dev/Code/blog' });
    for (let i = 0; i < 3; i += 1) {
      await core.sites.start({ siteId: site.id });
      await core.sites.stop({ siteId: site.id });
    }
    const last = await core.sites.logs.read({ siteId: site.id, process: 'web', limit: 2 });
    expect(last.lines).toHaveLength(2);
    const earlier = await core.sites.logs.read({ siteId: site.id, process: 'web', before: last.start });
    expect(earlier.lines).toHaveLength(1);
    expect(earlier.end).toBe(last.start);
    expect(earlier.start).toBe(0);
  });
});

describe('run branch', () => {
  async function runBranch(branch: string, extra: Record<string, unknown> = {}) {
    const { core } = sites();
    const progress: CoreEvents['sites.branches.progress'][] = [];
    const finished: CoreEvents['sites.branches.finished'][] = [];
    core.on('sites.branches.progress', (p) => progress.push(p));
    core.on('sites.branches.finished', (p) => finished.push(p));
    const plan = await core.sites.branches.plan({
      kind: 'create',
      projectId: SHOP_PROJECT,
      branch,
      ...extra,
    });
    const run = await core.sites.branches.apply({ planId: plan.planId });
    await until(() => finished.length > 0);
    return { core, plan, run, progress, finished };
  }

  it('plans, applies step by step, and leaves a branch site review can find', async () => {
    const { core, plan, run, progress, finished } = await runBranch('pr-42', {
      remoteRef: 'refs/pull/42/head',
      pullRequest: { number: 42, author: 'bob', fork: true },
    });
    expect(plan.planId).toMatch(/^[0-9a-f]{64}$/);
    expect(plan.steps[0]).toMatchObject({ id: 'fetch', network: true });
    expect(plan.steps[1]?.argv).toEqual([
      'git',
      'worktree',
      'add',
      '--detach',
      '--',
      plan.site.worktreePath,
      'FETCH_HEAD',
    ]);
    expect(plan.env.find((row) => row.key === 'DATABASE_URL')).toEqual({
      key: 'DATABASE_URL',
      from: null,
      to: null,
      masked: true,
    });
    expect(progress.every((p) => p.siteId === run.siteId)).toBe(true);
    expect(plan.warnings).toContain('fork');
    expect(plan.head.sha).toBeNull();
    expect(progress.filter((p) => p.state === 'done').map((p) => p.step)).toEqual(
      plan.steps.map((s) => s.id),
    );
    expect(finished[0]).toMatchObject({ runId: run.runId, siteId: run.siteId, outcome: 'ok' });
    const site = await core.sites.branches.get({ projectId: SHOP_PROJECT, branch: 'pr-42' });
    expect(site).toMatchObject({
      id: run.siteId,
      branch: {
        mainSiteId: SITE_IDS.shop,
        name: 'pr-42',
        run: { runId: run.runId, step: 'start', state: 'done' },
      },
    });
  });

  it("shows a pull request's pinned head, and withholds secrets from an untrusted run only", async () => {
    const { core } = sites();
    const headSha = '0123456789abcdef0123456789abcdef01234567';
    const fork = await core.sites.branches.plan({
      kind: 'create',
      projectId: SHOP_PROJECT,
      branch: 'pr-43',
      remoteRef: 'refs/pull/43/head',
      pullRequest: { number: 43, author: 'bob', fork: true, headSha },
    });
    expect(fork.head).toEqual({ ref: 'refs/pull/43/head', sha: headSha });
    expect(fork.warnings).toEqual(expect.arrayContaining(['fork', 'secretsWithheld']));
    const sameRepository = await core.sites.branches.plan({
      kind: 'create',
      projectId: SHOP_PROJECT,
      branch: 'pr-44',
      remoteRef: 'refs/pull/44/head',
      pullRequest: { number: 44, author: 'ana', fork: false },
    });
    expect(sameRepository.warnings).not.toContain('secretsWithheld');
    const branch = await core.sites.branches.plan({
      kind: 'create',
      projectId: SHOP_PROJECT,
      branch: 'feature-y',
    });
    expect(branch.warnings).not.toContain('secretsWithheld');
  });

  it('runs a pull request that doesn’t say fork: false as the core does: a new APP_KEY, no copy', async () => {
    const { core } = sites();
    const appKey = { key: 'APP_KEY', from: null, to: null, masked: true };
    const pull = (n: number, extra: object = {}) =>
      core.sites.branches.plan({
        kind: 'create',
        projectId: SHOP_PROJECT,
        branch: `pr-${n}`,
        remoteRef: `refs/pull/${n}/head`,
        ...extra,
      });
    const untrusted = [
      await pull(45),
      await pull(46, { pullRequest: { number: 46, author: 'bob', fork: true } }),
    ];
    for (const plan of untrusted) {
      expect(plan.warnings).toEqual(expect.arrayContaining(['fork', 'secretsWithheld']));
      expect(plan.env).toContainEqual(appKey);
    }
    const trusted = await pull(47, { pullRequest: { number: 47, author: 'ana', fork: false } });
    expect(trusted.warnings).not.toContain('fork');
    expect(trusted.warnings).not.toContain('secretsWithheld');
    expect(trusted.env).not.toContainEqual(appKey);
    await expect(pull(48, { database: 'copy' })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(
      pull(49, { database: 'copy', pullRequest: { number: 49, author: 'ana', fork: false } }),
    ).resolves.toMatchObject({ kind: 'create' });
  });

  it('refuses to copy the main database onto a branch database that exists already (targetExists, 2.37.0)', async () => {
    const { core } = sites();
    // staging-shop (MySQL) serves shop_archive: the branch `archive` would copy onto it.
    const copy = (branch: string) =>
      core.sites.branches.plan({
        kind: 'create',
        projectId: SHOP_PROJECT,
        environmentKey: 'staging',
        branch,
        database: 'copy',
      });
    await expect(copy('archive')).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'targetExists' },
    });
    await expect(copy('refunds')).resolves.toMatchObject({ kind: 'create' });
  });

  it("suggests the shop repository's branches and origin's, and none for a folder that isn't one", async () => {
    const { core } = sites();
    const refs = await core.sites.branches.refs({ projectId: SHOP_PROJECT });
    expect(refs.local).toContain('main');
    expect(refs.remote).toContain('feature-y');
    expect(refs.remote.filter((name) => refs.local.includes(name))).toEqual([]);
    const other = await core.projects.create({ rootPath: '/Users/dev/Code/blog' });
    expect(await core.sites.branches.refs({ projectId: other.id })).toEqual({ local: [], remote: [] });
    await expect(core.sites.branches.refs({ projectId: 'nope' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('fails at the step a fail-<step> branch names', async () => {
    const { core, finished, run } = await runBranch('fail-migrate');
    expect(finished[0]).toMatchObject({ outcome: 'failed', step: 'migrate' });
    // The site stays, saying where its run failed, so its remove plan can clean up after it.
    const site = await core.sites.branches.get({ projectId: SHOP_PROJECT, branch: 'fail-migrate' });
    expect(site?.branch?.run).toEqual({ runId: run.runId, step: 'migrate', state: 'failed' });
    expect(site?.runtime.state).toBe('stopped');
  });

  it('lets only the window that applied the plan cancel its run', async () => {
    const { core, mock } = sites();
    const other = mock.createClient({ windowId: 'w2', validateResults: true });
    const plan = await core.sites.branches.plan({
      kind: 'create',
      projectId: SHOP_PROJECT,
      branch: 'slow-one',
    });
    const run = await core.sites.branches.apply({ planId: plan.planId });
    await expect(other.sites.branches.cancel({ runId: run.runId })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    const finished = new Promise<CoreEvents['sites.branches.finished']>((resolve) =>
      core.on('sites.branches.finished', resolve),
    );
    await core.sites.branches.cancel({ runId: run.runId });
    expect(await finished).toMatchObject({ outcome: 'cancelled' });
    expect((await core.sites.get({ siteId: run.siteId })).branch?.run?.state).toBe('cancelled');
  });

  it('refuses a plan id it never made', async () => {
    const { core } = sites();
    await expect(core.sites.branches.apply({ planId: 'a'.repeat(64) })).rejects.toMatchObject({
      code: 'PREVIEW_REQUIRED',
    });
  });

  it('plans a reset and a remove for a branch site, both destructive', async () => {
    const { core } = sites();
    for (const kind of ['resetDatabase', 'remove'] as const) {
      const plan = await core.sites.branches.plan({ kind, siteId: SITE_IDS.featureX });
      expect(plan).toMatchObject({ kind, approval: { riskClass: 'destructive' } });
    }
    await expect(core.sites.branches.plan({ kind: 'remove', siteId: SITE_IDS.shop })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    await expect(core.sites.remove({ siteId: SITE_IDS.featureX })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });

  // Review Phase 2 plan §1.2 item 1: Update moves a running pull request's site to the head the tester reviewed.
  it('updates a branch site to a new head: checkout, migrate without seeding, restart, the database kept', async () => {
    const { core, run } = await runBranch('pr-43', {
      remoteRef: 'refs/pull/43/head',
      pullRequest: { number: 43, author: 'bob', fork: true },
    });
    const headSha = 'b'.repeat(40);
    const plan = await core.sites.branches.plan({
      kind: 'update',
      siteId: run.siteId,
      pullRequest: { number: 43, author: 'bob', fork: true, headSha },
    });
    expect(plan).toMatchObject({
      kind: 'update',
      head: { sha: headSha },
      database: null,
      approval: { riskClass: 'execute' },
      warnings: ['fork'],
    });
    const ids = plan.steps.map((step) => step.id);
    expect(ids).toEqual(expect.arrayContaining(['fetch', 'checkout', 'migrate', 'restart']));
    expect(ids).not.toContain('seed');
    expect(ids).not.toContain('database');
    expect(plan.steps.find((step) => step.id === 'checkout')?.argv).toEqual([
      'git',
      'checkout',
      '--detach',
      headSha,
    ]);
    const finished: CoreEvents['sites.branches.finished'][] = [];
    core.on('sites.branches.finished', (p) => finished.push(p));
    await core.sites.branches.apply({ planId: plan.planId });
    await until(() => finished.length > 0);
    expect(finished[0]).toMatchObject({ siteId: run.siteId, outcome: 'ok' });
    const site = await core.sites.branches.get({ projectId: SHOP_PROJECT, branch: 'pr-43' });
    expect(site?.branch?.head.sha).toBe(headSha);
    expect(site?.branch?.database).not.toBeNull();
  });
});
