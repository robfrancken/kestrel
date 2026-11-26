import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { APP_LOG, SITE_CHECK_IDS, type CoreEvents } from '@suite/contracts';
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

  // Hunt 7 S8: a second site for a folder was refused with INVALID_INPUT's generic "Check the values you entered".
  test('refuses a second site for a folder, naming the site that has it and what to do', async ({
    core,
    target,
  }) => {
    const rootPath = await plainFolder(core, target);
    await core.sites.create({ rootPath, name: 'Plain' });
    await expect(core.sites.create({ rootPath, name: 'Again' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      message: expect.stringMatching(/^Plain serves .+ already$/) as string,
      hint: 'Open Plain in the sidebar: a folder has one site.',
    });
    expect((await core.sites.list({})).map((site) => site.name)).toEqual(['Plain']);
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
      // The direct URL always; the URL is the router's once it listens (local sites design §7.2, WP 13.9).
      const served = await core.sites.get({ siteId: site.id });
      expect(served.directUrl).toBe('http://127.0.0.1:8200');
      expect([served.directUrl, `http://${served.slug}.localhost:8180`]).toContain(served.url);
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

  test('checks the folder first, then PHP, in the health ladder’s order', async ({ core, target }) => {
    const site = await core.sites.create({ rootPath: await plainFolder(core, target) });
    const checks = await core.sites.checks({ siteId: site.id });
    const ids = checks.map((check) => check.id).filter((id) => id !== 'windowsPath');
    expect(ids.slice(0, 2)).toEqual(['folder', 'php']);
    expect(checks[0]?.state).toBe('ok');
    const order = checks.map((check) => SITE_CHECK_IDS.indexOf(check.id));
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  // Local sites design §4.3, §10.1 (2.28.0): the project file's `sites` section.
  test('reads, saves and reads again the project file’s sites section, whose commands then need approval', async ({
    core,
  }) => {
    const root = await chosenFolder(core, folder());
    const project = await core.projects.create({ rootPath: root });
    const site = await core.sites.create({ rootPath: root, projectId: project.id });
    expect(await core.sites.recipe.get({ siteId: site.id })).toMatchObject({
      state: 'absent',
      section: null,
      approval: 'notNeeded',
      commands: [],
    });
    await expect(core.sites.recipe.save({ siteId: site.id, section: { php: '^8.3' } })).rejects.toMatchObject(
      {
        code: 'INVALID_INPUT',
        data: { reason: 'noProjectFile' },
      },
    );
    await core.projects.writeFile({ projectId: project.id });
    const section = { processes: { worker: { run: ['php', 'worker.php'] } } };
    const saved = await core.sites.recipe.save({ siteId: site.id, section });
    expect(saved.recipe).toEqual({ state: 'ok', approval: 'needed' });
    expect(saved.processes.find((process) => process.key === 'worker')).toMatchObject({
      origin: 'project',
      readiness: 'spawned',
    });
    expect(await core.sites.recipe.get({ siteId: site.id })).toMatchObject({
      state: 'ok',
      section,
      commands: ['worker: php worker.php'],
    });
    const loose = await core.sites.create({ rootPath: await chosenFolder(core, folder()) });
    await expect(core.sites.recipe.save({ siteId: loose.id, section: {} })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'noProject' },
    });
  });

  // §10.2: on the core, composer.json's dev script is a source; the mock reads no files.
  test('suggests a recipe without writing it', async ({ core, target }) => {
    const dir = folder();
    const dev = 'npx concurrently "php artisan serve" "php artisan pail" --names=server,logs';
    writeFileSync(path.join(dir, 'composer.json'), JSON.stringify({ scripts: { dev: [dev] } }));
    const root = await chosenFolder(core, dir);
    const project = await core.projects.create({ rootPath: root });
    await core.projects.writeFile({ projectId: project.id });
    const site = await core.sites.create({ rootPath: root, projectId: project.id });
    const suggestion = await core.sites.recipe.suggest({ siteId: site.id });
    expect(Array.isArray(suggestion.sources)).toBe(true);
    if (target === 'core')
      expect(suggestion.sources.find((source) => source.kind === 'composer')?.skipped).toContain(
        'scripts.dev.pail: appLog',
      );
    expect((await core.sites.recipe.get({ siteId: site.id })).state).toBe('absent');
  });

  // §8 (2.28.0): a folder without a compose file has no services, whatever the container runtime's state.
  // It starts processes (the site's detection and docker compose): past Vitest's 5 s under the full contract run's
  // load (fix-dev-checks-1028), so it gets the time the other process-starting cases get.
  test('lists no services for a folder without a compose file, and starts none', async ({ core, target }) => {
    const site = await core.sites.create({ rootPath: await plainFolder(core, target) });
    const services = await core.sites.services.list({ siteId: site.id });
    expect(services).toMatchObject({ source: { kind: 'none', file: null }, services: [] });
    const started = core.sites.services.start({ siteId: site.id });
    await expect(started).rejects.toMatchObject({ data: { reason: expect.any(String) as string } });
  });

  // §10.4 (2.28.0): copyEnvExample never invents a .env, and only a Laravel site has the app log.
  test('copies no .env without a .env.example, and has no app log on a plain PHP site', async ({
    core,
    target,
  }) => {
    const site = await core.sites.create({ rootPath: await plainFolder(core, target) });
    await expect(core.sites.fixCheck({ siteId: site.id, action: 'copyEnvExample' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    await expect(core.sites.logs.read({ siteId: site.id, process: APP_LOG })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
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

  // 2.37.0 (02 §5.an): the reason the core already sent. The core needs a MySQL or Postgres server that holds the
  // branch's database to refuse it; packages/core/test/sites/branch-plan.test.ts covers it there.
  test(
    'refuses to copy the main database onto a branch database that exists already (targetExists)',
    async ({ core }) => {
      const { connections } = await core.connections.list();
      const mysql = connections.find((connection) => connection.engine === 'mysql');
      if (!mysql) throw new Error('The fixture needs a MySQL connection');
      // A Project named shop: the branch `archive` would copy into shop_archive, which the connection serves.
      const root = path.join(folder(), 'shop');
      mkdirSync(root);
      const project = await core.projects.create({ rootPath: await chosenFolder(core, root) });
      await core.projects.update({
        projectId: project.id,
        patch: { environments: [{ key: 'dev', name: 'Dev', tag: 'development' }] },
      });
      await core.projects.link({
        projectId: project.id,
        environmentKey: 'dev',
        applet: 'database',
        kind: 'connection',
        targetId: mysql.id,
      });
      const copy = (branch: string) =>
        core.sites.branches.plan({
          kind: 'create',
          projectId: project.id,
          environmentKey: 'dev',
          branch,
          database: 'copy',
        });
      await expect(copy('archive')).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        data: { reason: 'targetExists' },
      });
    },
    { mockOnly: 'C1 (needs a MySQL server)' },
  );

  test('refuses a plan it never made, and a run it never started', async ({ core }) => {
    await expect(core.sites.branches.apply({ planId: 'a'.repeat(64) })).rejects.toMatchObject({
      code: 'PREVIEW_REQUIRED',
    });
    await expect(core.sites.branches.cancel({ runId: 'nope' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  // Phase 3 (plan §5 PR 1, 2.32.0): each case is mock only until its core WP lands. WP 13.15b: the core lists its
  // pinned manifest's builds for this computer.
  test('lists the managed runtimes of the manifest', async ({ core }) => {
    const rows = await core.sites.managed.list({});
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(['available', 'installing', 'installed']).toContain(row.state);
  });

  // A core install reaches a real download host, so this case stays mock only even after WP 13.15 (plan §2 item 1):
  // the installer's own tests cover the core with a loopback server.
  test(
    'installs a runtime, telling every window its progress, and cancels it',
    async ({ core, openWindow }) => {
      const other = openWindow('other');
      const progress = nextEvent(other, 'sites.managed.progress');
      const { installId } = await core.sites.managed.install({ kind: 'php', version: '8.5.8' });
      expect(await progress).toMatchObject({ installId, kind: 'php', version: '8.5.8' });
      await core.sites.managed.cancel({ installId });
      await expect(core.sites.managed.cancel({ installId })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    },
    { mockOnly: '13.15' },
  );

  test('lists the three system changes, and previews one with its hash', async ({ core }) => {
    expect((await core.sites.system.list({})).map((change) => change.kind)).toEqual([
      'testNames',
      'caTrust',
      'lowPorts',
    ]);
    const preview = await core.sites.system.preview({ kind: 'testNames' }).catch((error: unknown) => error);
    // The core reads the real computer: where another tool (Valet, Herd, lerd) owns /etc/resolver/test, it is
    // refused and never taken over (security review of #337), and an apply is refused the same way.
    const owned = (error: unknown) =>
      (error as { code?: string; data?: { reason?: string } }).data?.reason === 'ownedByAnotherTool';
    if (owned(preview)) {
      await expect(
        core.sites.system.apply({ kind: 'testNames', previewHash: 'c'.repeat(64) }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'ownedByAnotherTool' } });
      return;
    }
    expect(preview).toMatchObject({ kind: 'testNames', undo: false });
    expect((preview as { previewHash: string }).previewHash).toMatch(/^[0-9a-f]{64}$/);
    await expect(
      core.sites.system.apply({ kind: 'testNames', previewHash: 'c'.repeat(64) }),
    ).rejects.toMatchObject({ code: 'PREVIEW_REQUIRED' });
  });

  // WP 13.17a: the core lists each line its manifest has (Postgres 17 and 18, Mailpit 1); MySQL, MariaDB and Redis
  // join with WP 13.17b. Either way an instance is its kind and line, once.
  test('lists the native services, one per kind and line', async ({ core }) => {
    const services = await core.sites.native.list({});
    const ids = services.map((service) => service.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const service of services) expect(service.id).toBe(`${service.kind}-${service.line}`);
    expect(services.map((service) => service.kind)).toEqual(expect.arrayContaining(['postgres', 'mailpit']));
  });

  test('lists the tunnel tools, and refuses to share a site that isn’t running', async ({ core, target }) => {
    expect((await core.sites.shares.tools({})).tools.map((tool) => tool.kind)).toEqual([
      'cloudflare',
      'ngrok',
      'expose',
    ]);
    const site = await core.sites.create({ rootPath: await plainFolder(core, target) });
    await expect(
      core.sites.shares.start({ siteId: site.id, kind: 'cloudflare', minutes: 60, requireKey: true }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'notSharable' } });
    await core.sites.remove({ siteId: site.id });
  });

  test('compares an environment with no site and no server as problems, not errors', async ({ core }) => {
    const project = await core.projects.create({ rootPath: await chosenFolder(core, folder()) });
    const parity = await core.sites.parity({ projectId: project.id, environmentKey: 'local' });
    expect(parity).toMatchObject({ site: null, server: null, serverEnv: 'unknown' });
    expect(parity.problems).toEqual(expect.arrayContaining(['noLocalSite', 'noServer']));
  });

  test('lists no worktrees made elsewhere for a repository that has none', async ({ core, target }) => {
    const root = target === 'core' ? pullRequestRepository() : folder();
    const project = await core.projects.create({ rootPath: await chosenFolder(core, root) });
    expect(await core.sites.branches.worktrees({ projectId: project.id })).toEqual([]);
    await expect(
      core.sites.branches.adopt({ projectId: project.id, path: path.join(root, 'elsewhere') }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });
});
