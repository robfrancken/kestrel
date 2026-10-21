import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import type { CoreEvents, PromptRequest } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import type { Page } from '@playwright/test';

import { expect, reloadApp, test } from '../fixtures/app';
import type { PickPaths } from '../fixtures/dialogs';
import { pagesFor } from '../pages';
import { userFolder } from './helpers';

// Local sites design §12 "e2e" (WP 13.7, SITES-8, SITES-9): a git repository with a plain PHP site and a SQLite .env →
// run its branch feature-x through sites.branches.* → the worktree beside the repository has its own .env and SQLite
// file, the branch site serves the branch's page and is listed under its main site → remove leaves no worktree and no
// site, and the main checkout and its branch are untouched. Driven through the core client: the Run branch dialog, the
// `sites.runBranch` link and the router's `<branch>.<slug>.localhost` name are WPs 13.12 and 13.9's, which extend this
// spec. Needs a real PHP (`php-local`) and git. Run by the daily dev run only.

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
  await page.getByTestId(`projects.picker.project.${projectId}`).click();
  await expect(page.getByTestId('projects.environment.trigger')).toContainText('Local');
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

test('runs a branch in its own worktree, .env and SQLite file, lists it under its main site, and removes it', async ({
  page,
  core,
  pick,
}) => {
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
      .poll(async () => (await core.sites.get({ siteId: branchSite })).url, { timeout: 30_000 })
      .not.toBeNull();
    const { url } = await core.sites.get({ siteId: branchSite });
    expect(await (await fetch(url!)).text()).toBe('feature-x');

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
});
