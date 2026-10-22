import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { CoreEvents } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { afterAll, expect } from 'vitest';

import { chosenFolder, contract, nextEvent, type TargetName } from './_harness';

// sites.* (local sites design §4.2, §5, §9), against the mock and the core. A branch run on the core needs a git
// repository whose origin has the pull request's ref: the core gets one (a folder with a README, so nothing serves and
// no PHP is needed); the mock reads no files. Cases that serve a site need a usable PHP on the core. The
// mock reads no files, so a site that serves comes from its plain PHP fixture folder on the mock and from a temp folder
// with public/index.php on the core; expectations hold for both.

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function folder(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'suite-contract-sites-'));
  dirs.push(dir);
  return dir;
}

/**
 * A git repository at `<temp>/shop` whose origin (`<temp>/origin.git`) has `refs/pull/7/head`: a branch run's
 * worktree goes to `<temp>/shop.worktrees`, so it is cleaned up with the folder. `env` is the main checkout's `.env`,
 * not committed.
 */
function pullRequestRepository(env?: string): string {
  const base = folder();
  const root = path.join(base, 'shop');
  const origin = path.join(base, 'origin.git');
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=Test', ...args], {
      cwd,
      stdio: 'ignore',
    });
  mkdirSync(root);
  git(base, 'init', '-q', '--bare', '-b', 'main', origin);
  git(root, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(root, 'README.md'), '# shop\n');
  git(root, 'add', '.');
  git(root, 'commit', '-qm', 'First');
  git(root, 'remote', 'add', 'origin', origin);
  git(root, 'push', '-q', 'origin', 'main', 'main:refs/pull/7/head');
  if (env !== undefined) writeFileSync(path.join(root, '.env'), env);
  return root;
}

/** A plain PHP folder (`public/index.php`), granted as the user's choice. */
async function plainFolder(core: CoreClient, target: TargetName): Promise<string> {
  if (target === 'mock') return '/Users/dev/Code/blog';
  const dir = folder();
  mkdirSync(path.join(dir, 'public'));
  writeFileSync(path.join(dir, 'public', 'index.php'), '<?php echo "ok";');
  return chosenFolder(core, dir);
}

/** Resolves with the first sites.state for `siteId` that `predicate` accepts. */
function stateWhere(
  core: CoreClient,
  siteId: string,
  predicate: (payload: CoreEvents['sites.state']) => boolean,
  timeoutMs = 10_000,
): Promise<CoreEvents['sites.state']> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      off();
      reject(new Error('Timed out waiting for sites.state'));
    }, timeoutMs);
    const off = core.on('sites.state', (payload) => {
      if (payload.siteId !== siteId || !predicate(payload)) return;
      clearTimeout(timer);
      off();
      resolve(payload);
    });
  });
}

const SERVES = { coreNeeds: 'php' } as const;

contract('sites', ({ test }) => {
  test('starts with no sites, and NOT_FOUND for an unknown one', async ({ core }) => {
    expect(await core.sites.list({})).toEqual([]);
    await expect(core.sites.get({ siteId: 'nope' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  test('detects an empty folder as unknown, with no processes', async ({ core }) => {
    const detection = await core.sites.detect({ rootPath: await chosenFolder(core, folder()) });
    expect(detection).toMatchObject({ kind: 'unknown', processes: [], vendor: false, env: 'missing' });
  });

  test('creates, updates and removes a plain PHP site, telling every window', async ({
    core,
    target,
    openWindow,
  }) => {
    const other = openWindow('other');
    const created = nextEvent(other, 'sites.changed');
    const site = await core.sites.create({ rootPath: await plainFolder(core, target), name: 'Plain' });
    expect(site).toMatchObject({
      name: 'Plain',
      slug: 'plain',
      kind: 'php',
      branch: null,
      projectId: null,
    });
    expect(site.processes).toMatchObject([
      { key: 'web', enabled: true, preferredPort: 8200, readiness: 'port' },
    ]);
    expect(await created).toEqual({ siteId: site.id, reason: 'created' });
    expect((await core.sites.list({})).map((s) => s.id)).toEqual([site.id]);

    const updated = nextEvent(other, 'sites.changed');
    expect((await core.sites.update({ siteId: site.id, patch: { name: 'Renamed' } })).name).toBe('Renamed');
    expect((await updated).reason).toBe('updated');

    const removed = nextEvent(other, 'sites.changed');
    await core.sites.remove({ siteId: site.id });
    expect((await removed).reason).toBe('removed');
    await expect(core.sites.get({ siteId: site.id })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  test('links a Project site to its local environment', async ({ core }) => {
    const project = await core.projects.create({ rootPath: await chosenFolder(core, folder()) });
    const site = await core.sites.create({ rootPath: project.rootPath, projectId: project.id });
    expect(site.projectId).toBe(project.id);
    const key = site.environmentKey ?? '';
    const resolved = await core.projects.resolve({ projectId: project.id, environmentKey: key });
    expect(resolved?.links.some((link) => link.applet === 'sites' && link.targetId === site.id)).toBe(true);
  });

  test(
    'starts on its preferred port, runs, serves its URL and stops',
    async ({ core, target }) => {
      const site = await core.sites.create({ rootPath: await plainFolder(core, target) });
      const running = stateWhere(core, site.id, (p) => p.runtime.state === 'running');
      const runtime = await core.sites.start({ siteId: site.id });
      expect(runtime.processes.web).toMatchObject({ state: 'starting', port: 8200 });
      expect((await running).runtime.processes.web?.pid).not.toBeNull();
      expect((await core.sites.get({ siteId: site.id })).url).toBe('http://127.0.0.1:8200');
      await core.sites.stop({ siteId: site.id });
      expect(await core.sites.get({ siteId: site.id })).toMatchObject({
        url: null,
        runtime: { state: 'stopped' },
      });
    },
    SERVES,
  );

  test(
    'writes a start marker to the process log, and sends new lines only to the windows that follow it',
    async ({ core, target, openWindow }) => {
      const other = openWindow('other');
      const theirs: unknown[] = [];
      other.on('sites.log', (payload) => theirs.push(payload));
      const site = await core.sites.create({ rootPath: await plainFolder(core, target) });
      const { end } = await core.sites.logs.follow({ siteId: site.id, process: 'web' });
      expect(end).toBe(0);
      const line = nextEvent(core, 'sites.log');
      await core.sites.start({ siteId: site.id });
      expect((await line).lines[0]?.text).toMatch(/started/);
      const page = await core.sites.logs.read({ siteId: site.id, process: 'web' });
      expect(page.start).toBe(0);
      expect(page.lines[0]?.offset).toBe(0);
      expect(theirs).toEqual([]);
      await core.sites.stop({ siteId: site.id });
      await core.sites.logs.clear({ siteId: site.id, process: 'web' });
      expect((await core.sites.logs.read({ siteId: site.id, process: 'web' })).lines).toEqual([]);
      await core.sites.logs.unfollow({ siteId: site.id, process: 'web' });
      await expect(core.sites.logs.read({ siteId: site.id, process: 'nope' })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
    },
    SERVES,
  );

  test('lists runtimes with versions, and never a usable wrapper', async ({ core }) => {
    const { php, node } = await core.sites.runtimes({ refresh: true });
    for (const runtime of [...php, ...node]) {
      // A wrapper is never run, not even for its version: that would start a container (local sites design §6.1).
      if (runtime.wrapper === null) expect(runtime.version).not.toBe('');
      else expect(runtime.usable).toBe(false);
    }
  });

  test('checks the folder first, then PHP', async ({ core, target }) => {
    const site = await core.sites.create({ rootPath: await plainFolder(core, target) });
    const checks = await core.sites.checks({ siteId: site.id });
    expect(checks.slice(0, 2).map((check) => check.id)).toEqual(['folder', 'php']);
    expect(checks[0]?.state).toBe('ok');
  });

  test('plans a branch run, applies it step by step, and finds the branch site afterwards', async ({
    core,
    target,
  }) => {
    const root = target === 'core' ? pullRequestRepository() : folder();
    const project = await core.projects.create({ rootPath: await chosenFolder(core, root) });
    const plan = await core.sites.branches.plan({
      kind: 'create',
      projectId: project.id,
      branch: 'pr-7',
      remoteRef: 'refs/pull/7/head',
      pullRequest: { number: 7, author: 'bob', fork: true },
    });
    expect(plan).toMatchObject({ kind: 'create', head: { ref: 'refs/pull/7/head', sha: null } });
    expect(plan.warnings).toContain('fork');
    expect(plan.steps.map((step) => step.id)).toContain('worktree');
    const progress: CoreEvents['sites.branches.progress'][] = [];
    core.on('sites.branches.progress', (payload) => progress.push(payload));
    const finished = nextEvent(core, 'sites.branches.finished', 10_000);
    const run = await core.sites.branches.apply({ planId: plan.planId });
    expect(await finished).toMatchObject({ runId: run.runId, siteId: run.siteId, outcome: 'ok' });
    expect(progress.length).toBeGreaterThan(0);
    expect(progress.every((p) => p.runId === run.runId && p.siteId === run.siteId)).toBe(true);
    const site = await core.sites.branches.get({ projectId: project.id, branch: 'pr-7' });
    expect(site).toMatchObject({
      id: run.siteId,
      branch: { name: 'pr-7', ref: 'refs/pull/7/head', run: { runId: run.runId, state: 'done' } },
    });
    expect(await core.sites.branches.get({ projectId: project.id, branch: 'other' })).toBeNull();
  });

  test("suggests the repository's branches and origin's, and none outside a repository", async ({
    core,
    target,
  }) => {
    // The mock's shop repository has main and origin's feature-y; on the core, origin gets feature-y pushed.
    let root = '/Users/dev/Code/shop';
    if (target === 'core') {
      root = pullRequestRepository();
      execFileSync('git', ['push', '-q', 'origin', 'main:refs/heads/feature-y'], {
        cwd: root,
        stdio: 'ignore',
      });
    }
    const project = await core.projects.create({ rootPath: await chosenFolder(core, root) });
    const refs = await core.sites.branches.refs({ projectId: project.id });
    expect(refs.local).toContain('main');
    expect(refs.remote).toContain('feature-y');
    expect(refs.remote).not.toContain('main');
    const elsewhere = await core.projects.create({ rootPath: await chosenFolder(core, folder()) });
    expect(await core.sites.branches.refs({ projectId: elsewhere.id })).toEqual({ local: [], remote: [] });
    await expect(core.sites.branches.refs({ projectId: 'nope' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  test("plans a pull request that doesn't say fork: false as untrusted: a new APP_KEY, secrets withheld, no copy", async ({
    core,
    target,
  }) => {
    const root =
      target === 'core' ? pullRequestRepository('APP_KEY=base64:main\nAPP_URL=http://localhost\n') : folder();
    const project = await core.projects.create({ rootPath: await chosenFolder(core, root) });
    const request = {
      kind: 'create' as const,
      projectId: project.id,
      branch: 'pr-7',
      remoteRef: 'refs/pull/7/head',
    };
    const plan = await core.sites.branches.plan(request);
    expect(plan.warnings).toEqual(expect.arrayContaining(['fork', 'secretsWithheld']));
    expect(plan.env).toContainEqual({ key: 'APP_KEY', from: null, to: null, masked: true });
    await expect(core.sites.branches.plan({ ...request, database: 'copy' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });

  test('refuses a plan it never made, and a run it never started', async ({ core }) => {
    await expect(core.sites.branches.apply({ planId: 'a'.repeat(64) })).rejects.toMatchObject({
      code: 'PREVIEW_REQUIRED',
    });
    await expect(core.sites.branches.cancel({ runId: 'nope' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
});
