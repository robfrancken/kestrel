import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import path from 'node:path';

import { brand } from '@suite/brand';
import { formatDeepLink, type CoreEvents, type PromptRequest } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import type { Page } from '@playwright/test';

import { expect, reloadApp, test } from '../fixtures/app';
import { reconnectingCoreClient } from '../fixtures/core-client';
import type { PickPaths } from '../fixtures/dialogs';
import { pagesFor } from '../pages';
import { closeApp, launchWith, pathPicker, userFolder } from './helpers';

// Local sites design §12 "e2e" (WP 13.7, SITES-8, SITES-9): a git repository with a plain PHP site and a SQLite .env →
// run its branch feature-x through sites.branches.* → the worktree beside the repository has its own .env and SQLite
// file, the branch site serves the branch's page and is listed under its main site → remove leaves no worktree and no
// site, and the main checkout and its branch are untouched. Driven through the core client. WP 13.12a adds the same
// run through the Run branch dialog (plan, Run, progress, the branch line, Remove from the UI; the router's
// `<branch>.<slug>.localhost` name is checked once the site's URL is the router's, WP 13.9b), and a `sites.runBranch` link that
// opens the pre-filled dialog and runs nothing. Needs a real PHP (`php-local`) and git. Run by the daily dev run only.

test.use({ requires: ['php-local'] });

const ENV = 'APP_NAME=shop\nAPP_URL=http://shop.test\nDB_CONNECTION=sqlite\n';

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'user.email=e2e@example.com', '-c', 'user.name=e2e', ...args], {
    cwd,
    stdio: 'pipe',
  })
    .toString()
    .trim();

/** `<user folder>/<name>`: a repository whose page names its branch, with branch feature-x and an untracked .env. */
function repository(name: string): string {
  const root = path.join(userFolder(), name);
  mkdirSync(path.join(root, 'public'), { recursive: true });
  git(root, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(root, '.gitignore'), '.env\n/database/*.sqlite\n');
  writeFileSync(path.join(root, 'public', 'index.php'), "<?php echo 'main';\n");
  git(root, 'add', '.');
  git(root, 'commit', '-qm', 'main');
  git(root, 'checkout', '-qb', 'feature-x');
  writeFileSync(path.join(root, 'public', 'index.php'), "<?php echo 'feature-x';\n");
  git(root, 'commit', '-qam', 'The feature');
  git(root, 'checkout', '-q', 'main');
  writeFileSync(path.join(root, '.env'), ENV);
  return root;
}

/** Skips the test while the core doesn't run branches yet (before WP 13.7 it answers UNSUPPORTED). */
async function needBranchCore(core: CoreClient): Promise<void> {
  const served = await core.sites.branches.get({ projectId: 'none', branch: 'none' }).then(
    () => true,
    (error: unknown) => (error as { code?: unknown } | null)?.code !== 'UNSUPPORTED',
  );
  test.skip(!served, 'The core answers UNSUPPORTED for sites.branches.*: it needs WP 13.7.');
}

async function seedProject(core: CoreClient, pick: PickPaths, root: string): Promise<string> {
  await pick('project', [root]);
  const projectId = (await core.projects.create({ rootPath: root })).id;
  await core.sites.create({ rootPath: root, projectId });
  return projectId;
}

async function activateProject(page: Page, projectId: string): Promise<void> {
  await page.getByTestId('projects.picker.trigger').click();
  const item = page.getByTestId(`projects.picker.project.${projectId}`);
  const name = (await item.innerText()).trim();
  await item.click();
  // A Local-only Project has no environment switcher, so the Project's name says the pick took.
  await expect(page.getByTestId('projects.switcher.name')).toHaveText(name);
}

/** Confirms what the ladder asks this client (remove is destructive: confirm on Local), as a person would. */
function confirmPrompts(core: CoreClient): () => void {
  return core.on('prompt.request', (request: PromptRequest) => {
    if (request.kind === 'confirm')
      void core.prompts.respond({
        promptId: request.promptId,
        response: { kind: 'confirm', confirmed: true, typedText: request.typed?.expected ?? '' },
      });
  });
}

/** Applies a plan and resolves with the run's finished event. */
async function run(core: CoreClient, planId: string): Promise<CoreEvents['sites.branches.finished']> {
  const finished = new Promise<CoreEvents['sites.branches.finished']>((resolve) => {
    const off = core.on('sites.branches.finished', (payload) => {
      off();
      resolve(payload);
    });
  });
  const { runId } = await core.sites.branches.apply({ planId });
  const done = await finished;
  expect(done.runId).toBe(runId);
  return done;
}

test(
  'runs a branch in its own worktree, .env and SQLite file, lists it under its main site, and removes it',
  { tag: ['@SITES-8', '@SITES-9'] },
  async ({ page, core, pick }) => {
    await needBranchCore(core);
    const root = repository('shop');
    const worktree = path.join(userFolder(), 'shop.worktrees', 'feature-x');
    const projectId = await seedProject(core, pick, root);
    const offPrompts = confirmPrompts(core);
    let siteId: string | null = null;
    try {
      const plan = await core.sites.branches.plan({ kind: 'create', projectId, branch: 'feature-x' });
      expect(plan.steps.map((step) => step.id)).toEqual(['worktree', 'env', 'database', 'start']);
      expect(plan.site.worktreePath).toBe(worktree);
      const done = await run(core, plan.planId);
      expect(done.outcome).toBe('ok');
      siteId = done.siteId;

      const sqlite = path.join(worktree, 'database', 'database.sqlite');
      expect(existsSync(sqlite)).toBe(true);
      const env = readFileSync(path.join(worktree, '.env'), 'utf8');
      expect(env).toContain('APP_NAME=shop');
      expect(env).toContain(`DB_DATABASE=${sqlite}`);
      expect(readFileSync(path.join(root, '.env'), 'utf8')).toBe(ENV);

      const branchSite = siteId;
      await expect
        .poll(async () => (await core.sites.get({ siteId: branchSite })).directUrl, { timeout: 30_000 })
        .not.toBeNull();
      const { directUrl } = await core.sites.get({ siteId: branchSite });
      expect(await (await fetch(directUrl!)).text()).toBe('feature-x');

      await reloadApp(page);
      await activateProject(page, projectId);
      const { sites } = pagesFor(page);
      await sites.show();
      const rows = sites.sidebar.locator('[data-testid^="sites.sidebar.site."]');
      await expect(rows).toHaveText([/shop/, /feature-x/]);
      await sites.open('feature-x');
      await sites.expectState('Running');

      const remove = await core.sites.branches.plan({ kind: 'remove', siteId: branchSite });
      expect((await run(core, remove.planId)).outcome).toBe('ok');
      siteId = null;
      expect(existsSync(worktree)).toBe(false);
      await expect(rows).toHaveText([/shop/]);
      expect(git(root, 'branch', '--list', 'feature-x')).toContain('feature-x');
      expect(git(root, 'branch', '--show-current')).toBe('main');
    } finally {
      // A failed run mustn't leave the branch site serving on the machine.
      if (siteId !== null) await core.sites.stop({ siteId }).catch(() => undefined);
      offPrompts();
    }
  },
);

// Review Phase 2 plan §1.2 item 1 (PR 8): a branch that runs already moves to its new head. The update fetches nothing
// for a local branch, checks the new commit out in the same worktree, restarts the site on it, and keeps its .env and
// SQLite file.
test(
  'updates a running branch site to the branch’s new commit, keeping its .env and database',
  { tag: ['@SITES-8'] },
  async ({ core, pick }) => {
    await needBranchCore(core);
    const root = repository('shop');
    const worktree = path.join(userFolder(), 'shop.worktrees', 'feature-x');
    const projectId = await seedProject(core, pick, root);
    const offPrompts = confirmPrompts(core);
    let siteId: string | null = null;
    try {
      const created = await core.sites.branches.plan({ kind: 'create', projectId, branch: 'feature-x' });
      const first = await run(core, created.planId);
      expect(first.outcome).toBe('ok');
      siteId = first.siteId;
      const branchSite = first.siteId;
      const env = readFileSync(path.join(worktree, '.env'), 'utf8');

      git(root, 'checkout', '-q', 'feature-x');
      writeFileSync(path.join(root, 'public', 'index.php'), "<?php echo 'feature-x, again';\n");
      git(root, 'commit', '-qam', 'The feature, again');
      const head = git(root, 'rev-parse', 'HEAD');
      git(root, 'checkout', '-q', 'main');

      const plan = await core.sites.branches.plan({ kind: 'update', siteId: branchSite });
      expect(plan.steps.map((step) => step.id)).toEqual(['checkout', 'restart']);
      expect(plan.head.sha).toBe(head);
      expect((await run(core, plan.planId)).outcome).toBe('ok');
      expect(git(worktree, 'rev-parse', 'HEAD')).toBe(head);
      expect(readFileSync(path.join(worktree, '.env'), 'utf8')).toBe(env);
      expect(existsSync(path.join(worktree, 'database', 'database.sqlite'))).toBe(true);
      await expect
        .poll(
          async () => {
            const { directUrl } = await core.sites.get({ siteId: branchSite });
            return directUrl === null ? null : await (await fetch(directUrl)).text();
          },
          { timeout: 30_000 },
        )
        .toBe('feature-x, again');

      const remove = await core.sites.branches.plan({ kind: 'remove', siteId: branchSite });
      expect((await run(core, remove.planId)).outcome).toBe('ok');
      siteId = null;
    } finally {
      if (siteId !== null) await core.sites.stop({ siteId }).catch(() => undefined);
      offPrompts();
    }
  },
);

/** GETs a URL; `host` sends that Host header (the router maps it to a site), with the request to 127.0.0.1. */
function get(url: string, host?: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request(url, { headers: host === undefined ? {} : { host } }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => (body += chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

test(
  'the Run branch dialog runs feature-x, shows its progress and branch line, and Remove leaves no worktree',
  { tag: ['@SITES-8', '@SITES-9'] },
  async ({ page, core, pick }) => {
    test.setTimeout(240_000);
    await needBranchCore(core);
    const root = repository('shop');
    const worktree = path.join(userFolder(), 'shop.worktrees', 'feature-x');
    const projectId = await seedProject(core, pick, root);
    await reloadApp(page);
    await activateProject(page, projectId);
    const { sites } = pagesFor(page);
    await sites.show();
    await sites.open('shop');
    try {
      await sites.planBranch('feature-x');
      await expect(sites.planStep('worktree')).toContainText('feature-x');
      await expect(page.getByTestId('sites.branch.plan.env.DB_DATABASE')).toBeVisible();
      // Nothing ran yet: there is no branch site before Run.
      expect(await core.sites.branches.get({ projectId, branch: 'feature-x' })).toBeNull();
      await sites.branchRun.click();
      await expect(sites.progress().first()).toBeVisible();
      await expect(sites.branchOutcome).toHaveText('feature-x is ready.', { timeout: 180_000 });
      await expect(page.getByTestId('sites.branch.progress.start')).toHaveAttribute('data-state', 'done');

      const site = await core.sites.branches.get({ projectId, branch: 'feature-x' });
      expect(site?.branch?.worktreePath).toBe(worktree);
      expect(existsSync(path.join(worktree, '.env'))).toBe(true);
      await expect
        .poll(async () => (await core.sites.get({ siteId: site?.id ?? '' })).directUrl, { timeout: 30_000 })
        .not.toBeNull();
      const served = await core.sites.get({ siteId: site?.id ?? '' });
      expect((await get(served.directUrl ?? '')).body).toBe('feature-x');
      // The router starts with the first running site; while it listens, the site's URL is <branch slug>.<main site's
      // slug>.localhost on its port (§7.2, WP 13.9b), and the router forwards that Host, port included, to the site.
      const main = await core.sites.get({ siteId: site?.branch?.mainSiteId ?? '' });
      const host = `${site?.branch?.slug ?? ''}.${main.slug}.localhost`;
      const routed = new RegExp(`^http://${host.replaceAll('.', '\\.')}:(\\d+)$`).exec(served.url ?? '');
      if (routed)
        expect((await get(`http://127.0.0.1:${routed[1]}/`, `${host}:${routed[1]}`)).body).toBe('feature-x');

      await page.getByTestId('sites.branch.showSite').click();
      await expect(sites.name).toHaveText('feature-x');
      await expect(page.getByTestId('sites.branch.line.branch')).toContainText('feature-x');
      await expect(page.getByTestId('sites.branch.line.worktree')).toContainText(worktree);
      await sites.removeBranch();
      await expect.poll(() => existsSync(worktree), { timeout: 30_000 }).toBe(false);
      expect(await core.sites.branches.get({ projectId, branch: 'feature-x' })).toBeNull();
      // Remove never deletes the git branch.
      expect(git(root, 'branch', '--list', 'feature-x')).toContain('feature-x');
    } finally {
      const left = await core.sites.branches.get({ projectId, branch: 'feature-x' }).catch(() => null);
      if (left) await core.sites.stop({ siteId: left.id }).catch(() => undefined);
    }
  },
);

/** A first run that makes the Project and its main site and turns labs.projects on; skips without the branch core. */
async function firstRun(appDir: string, root: string): Promise<string> {
  const first = await launchWith(appDir);
  try {
    const core = reconnectingCoreClient(first.page);
    await needBranchCore(core);
    await pathPicker(first.app, first.page)('project', [root]);
    const projectId = (await core.projects.create({ rootPath: root })).id;
    await core.sites.create({ rootPath: root, projectId });
    await core.settings.set({ key: 'labs.projects', value: true });
    core.close();
    return projectId;
  } finally {
    await closeApp(first.app);
  }
}

test(
  'a sites.runBranch link opens the pre-filled Run branch dialog, and runs nothing',
  { tag: ['@SITES-8'] },
  async ({ dataDir }) => {
    const appDir = path.join(dataDir, 'app');
    const root = repository('shop');
    const projectId = await firstRun(appDir, root);
    const link = formatDeepLink(
      { commandId: 'sites.runBranch', project: 'shop', env: 'local', payload: { branch: 'feature-x' } },
      brand.executableName,
    );
    const { app, page } = await launchWith(appDir, { args: [link], welcome: false });
    try {
      const { links, sites } = pagesFor(page);
      await expect(links.root).toBeVisible();
      await expect(sites.branchDialog).toHaveCount(0);
      await links.open();
      await expect(sites.branchDialog).toBeVisible();
      await expect(sites.branchField).toHaveValue('feature-x');
      await expect(page.getByTestId('sites.branch.plan.more.toggle')).toBeVisible({ timeout: 30_000 });
      await sites.showPlan();
      await expect(sites.planStep('worktree')).toContainText('feature-x');
      await expect(sites.progress()).toHaveCount(0);
      const core = reconnectingCoreClient(page);
      expect(await core.sites.branches.get({ projectId, branch: 'feature-x' })).toBeNull();
      core.close();
      await page.getByTestId('sites.branch.close').click();
      await expect(sites.branchDialog).toBeHidden();
      expect(existsSync(path.join(userFolder(), 'shop.worktrees', 'feature-x'))).toBe(false);
    } finally {
      await closeApp(app);
    }
  },
);
