import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import path from 'node:path';

import { brand } from '@suite/brand';
import { formatDeepLink } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import type { Page } from '@playwright/test';

import { expect, test } from '../fixtures/app';
import { reconnectingCoreClient } from '../fixtures/core-client';
import type { PickPaths } from '../fixtures/dialogs';
import { pagesFor } from '../pages';
import { closeApp, launchWith, pathPicker, userFolder } from './helpers';

// Local sites design §12 "e2e", Phase 2 (WP 13.12a): run branch against the real core. A fixture git repository with
// a plain PHP site whose `.env` uses SQLite, and a branch feature-x → Run branch from the dialog → the worktree, its
// own `.env` and its SQLite file exist, and the branch site serves feature-x's page; where the plan has the router
// (no `noRouter`), the router answers for feature-x.<slug>.localhost by its Host header → Remove leaves neither the
// worktree nor the record, and keeps the git branch. A sites.runBranch link opens the pre-filled dialog and runs
// nothing. Migrate and seed run for Laravel only; the core's integration tests (WP 13.7) cover them. Needs a real PHP
// (`php-local`), git, and the core's run branch (WP 13.7): until it lands, the core answers UNSUPPORTED and the tests
// skip.

test.use({ requires: ['php-local'] });

const scheme = brand.executableName;

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=Tester', '-c', 'user.email=tester@example.com', ...args], {
    cwd,
    encoding: 'utf8',
  }).trim();
}

/**
 * A plain PHP site on main whose `.env` (not committed) uses SQLite, and a branch feature-x whose page says so. Its
 * project file names the Project `shop`, with one local environment.
 */
function fixtureRepository(): string {
  const root = path.join(userFolder(), 'shop');
  mkdirSync(path.join(root, 'public'), { recursive: true });
  mkdirSync(path.join(root, 'database'), { recursive: true });
  mkdirSync(path.join(root, `.${scheme}`), { recursive: true });
  writeFileSync(path.join(root, 'composer.json'), `${JSON.stringify({ require: { php: '>=8.1' } })}\n`);
  writeFileSync(path.join(root, 'public', 'index.php'), "<?php echo 'shop on main';\n");
  writeFileSync(path.join(root, 'database', '.gitkeep'), '');
  writeFileSync(path.join(root, '.gitignore'), '.env\ndatabase/*.sqlite\n');
  writeFileSync(
    path.join(root, `.${scheme}`, 'project.json'),
    `${JSON.stringify(
      { version: 1, name: 'shop', environments: [{ key: 'local', name: 'Local', tag: 'local' }] },
      null,
      2,
    )}\n`,
  );
  writeFileSync(
    path.join(root, '.env'),
    'APP_URL=http://shop.test\nDB_CONNECTION=sqlite\nDB_DATABASE=database/database.sqlite\n',
  );
  git(root, 'init', '--quiet', '--initial-branch=main');
  git(root, 'add', '--all');
  git(root, 'commit', '--quiet', '--message', 'The shop');
  git(root, 'checkout', '--quiet', '-b', 'feature-x');
  writeFileSync(path.join(root, 'public', 'index.php'), "<?php echo 'shop on feature-x';\n");
  git(root, 'commit', '--quiet', '--all', '--message', 'Say feature-x');
  git(root, 'checkout', '--quiet', 'main');
  return root;
}

async function seedProject(core: CoreClient, pick: PickPaths, root: string): Promise<string> {
  await pick('project', [root]);
  return (await core.projects.create({ rootPath: root })).id;
}

/** Skips the test while the core doesn't run branches yet (WP 13.7 answers sites.branches.*; before it, UNSUPPORTED). */
async function needRunBranchCore(core: CoreClient, projectId: string): Promise<void> {
  const served = await core.sites.branches.get({ projectId, branch: 'feature-x' }).then(
    () => true,
    // The client rejects with the core's SuiteError, a plain object with a `code`.
    (error: unknown) => (error as { code?: unknown } | null)?.code !== 'UNSUPPORTED',
  );
  test.skip(!served, 'The core answers UNSUPPORTED for sites.branches.*: it needs WP 13.7.');
}

async function activateProject(page: Page, projectId: string): Promise<void> {
  await page.getByTestId('projects.picker.trigger').click();
  await page.getByTestId(`projects.picker.project.${projectId}`).click();
  await expect(page.getByTestId('projects.environment.trigger')).toContainText('Local');
}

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

/** The branch site once its web process answers: its URL is its loopback port's. */
async function servedSite(core: CoreClient, projectId: string) {
  let site = await core.sites.branches.get({ projectId, branch: 'feature-x' });
  await expect
    .poll(
      async () => {
        site = await core.sites.branches.get({ projectId, branch: 'feature-x' });
        return site?.runtime.state === 'running' && site.url !== null;
      },
      { timeout: 60_000 },
    )
    .toBe(true);
  return site!;
}

test('Run branch serves feature-x from its own worktree, .env and SQLite file, and Remove leaves neither', async ({
  page,
  core,
  pick,
}) => {
  test.setTimeout(240_000);
  const root = fixtureRepository();
  const projectId = await seedProject(core, pick, root);
  await needRunBranchCore(core, projectId);
  await activateProject(page, projectId);
  const sites = pagesFor(page).sites;
  await sites.show();
  await sites.addActiveProject('PHP');

  try {
    await sites.planBranch('feature-x');
    await expect(sites.planStep('worktree')).toContainText('feature-x');
    await expect(page.getByTestId('sites.branch.plan.env.APP_URL')).toBeVisible();
    // Nothing ran yet: there is no branch site before Run.
    expect(await core.sites.branches.get({ projectId, branch: 'feature-x' })).toBeNull();
    const routed = (await page.getByTestId('sites.branch.plan.warning.noRouter').count()) === 0;
    await sites.branchRun.click();
    await expect(sites.progress().first()).toBeVisible();
    await expect(sites.branchOutcome).toHaveText('feature-x is ready.', { timeout: 180_000 });

    const site = await servedSite(core, projectId);
    const worktree = site.branch?.worktreePath ?? '';
    expect(existsSync(path.join(worktree, '.git'))).toBe(true);
    const env = readFileSync(path.join(worktree, '.env'), 'utf8');
    expect(env).toContain('DB_CONNECTION=sqlite');
    expect(env).not.toContain('APP_URL=http://shop.test');
    expect(
      existsSync(site.branch?.database?.file ?? path.join(site.rootPath, 'database', 'database.sqlite')),
    ).toBe(true);
    expect((await get(site.url ?? '')).body).toContain('shop on feature-x');
    if (routed) {
      // <branch slug>.<main site's slug>.localhost on the router's port (§7.2).
      const main = await core.sites.get({ siteId: site.branch?.mainSiteId ?? '' });
      const host = `${site.branch?.slug ?? ''}.${main.slug}.localhost`;
      expect((await get('http://127.0.0.1:8180/', host)).body).toContain('shop on feature-x');
    }
    // The user's own checkout is untouched.
    expect(readFileSync(path.join(root, '.env'), 'utf8')).toContain('APP_URL=http://shop.test');

    await page.getByTestId('sites.branch.showSite').click();
    await expect(sites.name).toHaveText('feature-x');
    await expect(page.getByTestId('sites.branch.line.worktree')).toContainText(worktree);
    await sites.removeBranch();
    await expect.poll(() => existsSync(worktree), { timeout: 30_000 }).toBe(false);
    expect(await core.sites.branches.get({ projectId, branch: 'feature-x' })).toBeNull();
    // Remove never deletes the git branch.
    expect(git(root, 'branch', '--list', 'feature-x')).toContain('feature-x');
  } finally {
    const left = await core.sites.branches.get({ projectId, branch: 'feature-x' }).catch(() => null);
    if (left) {
      const plan = await core.sites.branches.plan({ kind: 'remove', siteId: left.id });
      await core.sites.branches
        .apply({
          planId: plan.planId,
          ...(plan.approval.typedText === null ? {} : { typed: plan.approval.typedText }),
        })
        .catch(() => undefined);
    }
  }
});

/** A first run that makes the Project and turns labs.projects on; skips while the core can't run branches. */
async function firstRun(appDir: string, root: string): Promise<string> {
  const first = await launchWith(appDir);
  try {
    const core = reconnectingCoreClient(first.page);
    await pathPicker(first.app, first.page)('project', [root]);
    const projectId = (await core.projects.create({ rootPath: root })).id;
    await core.settings.set({ key: 'labs.projects', value: true });
    await needRunBranchCore(core, projectId);
    core.close();
    return projectId;
  } finally {
    await closeApp(first.app);
  }
}

test('a sites.runBranch link opens the pre-filled Run branch dialog, and runs nothing', async ({
  dataDir,
}) => {
  const appDir = path.join(dataDir, 'app');
  const root = fixtureRepository();
  const projectId = await firstRun(appDir, root);
  const link = formatDeepLink(
    { commandId: 'sites.runBranch', project: 'shop', env: 'local', payload: { branch: 'feature-x' } },
    scheme,
  );
  const { app, page } = await launchWith(appDir, { args: [link], welcome: false });
  try {
    const { links, sites } = pagesFor(page);
    await expect(links.root).toBeVisible();
    await expect(sites.branchDialog).toHaveCount(0);
    await links.open();
    await expect(sites.branchDialog).toBeVisible();
    await expect(sites.branchField).toHaveValue('feature-x');
    await expect(sites.planStep('worktree')).toContainText('feature-x', { timeout: 30_000 });
    await expect(sites.progress()).toHaveCount(0);
    const core = reconnectingCoreClient(page);
    expect(await core.sites.branches.get({ projectId, branch: 'feature-x' })).toBeNull();
    core.close();
    await page.getByTestId('sites.branch.close').click();
    await expect(sites.branchDialog).toBeHidden();
    expect(existsSync(path.join(path.dirname(root), 'shop.worktrees', 'feature-x'))).toBe(false);
  } finally {
    await closeApp(app);
  }
});
