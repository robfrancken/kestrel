import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { brand } from '@suite/brand';
import type { CoreClient } from '@suite/rpc';
import { startFakeGitHub, type FakeGitHub } from '@suite/fake-github';

import { expect, test as base } from '../fixtures/app';
import type { PickPaths } from '../fixtures/dialogs';
import { pagesFor } from '../pages';
import { userFolder } from './helpers';

// Review design §5.2, e2e for WP 14.7: Run locally through sites. A Project from a fixture repository whose local bare
// remote has refs/pull/128/head (the fake GitHub serves acme/shop's #128, so the fixture uses its number, not the
// spec's #1; the fake's head is moved to the fixture's commit). Run locally opens sites' Run branch dialog pre-filled
// with pr-128 and refs/pull/128/head, and nothing runs until Run; after Run the session's target bar follows the
// progress, then shows Open site; the check run names the commit the branch site serves. Needs a real PHP on this
// machine for the site (`php-local`), git, the core's run branch (WP 13.7) and sites' Run branch dialog (WP 13.12):
// until those are in, the test skips.

const test = base.extend<{ github: FakeGitHub }>({
  // eslint-disable-next-line no-empty-pattern -- Playwright requires the destructuring pattern.
  github: async ({}, use) => {
    const fake = await startFakeGitHub();
    process.env['SUITE_TEST_GITHUB_URL'] = fake.url;
    try {
      await use(fake);
    } finally {
      delete process.env['SUITE_TEST_GITHUB_URL'];
      await fake.close();
    }
  },
  // The fake must be listening, and its address in the environment, before the app launches.
  dataDir: async ({ github, dataDir }, use) => {
    void github;
    await use(dataDir);
  },
});

test.use({ requires: ['php-local'] });

const CHECK_RUNS = /^\/repos\/acme\/shop\/check-runs$/;

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=Tester', '-c', 'user.email=tester@example.com', ...args], {
    cwd,
    encoding: 'utf8',
  }).trim();
}

/**
 * A checkout of a plain PHP site whose origin is a local bare repository holding main and #128's head at
 * refs/pull/128/head, as GitHub keeps a pull request's. Its project file names acme/shop. Returns the checkout and
 * #128's head commit.
 */
function fixtureRepository(): { root: string; head: string } {
  const folder = userFolder();
  const remote = path.join(folder, 'shop.git');
  const root = path.join(folder, 'shop');
  mkdirSync(remote, { recursive: true });
  mkdirSync(path.join(root, 'public'), { recursive: true });
  mkdirSync(path.join(root, `.${brand.executableName}`), { recursive: true });
  git(remote, 'init', '--bare', '--quiet');
  git(root, 'init', '--quiet', '--initial-branch=main');
  writeFileSync(path.join(root, 'composer.json'), `${JSON.stringify({ require: { php: '>=8.1' } })}\n`);
  writeFileSync(path.join(root, 'public', 'index.php'), "<?php echo 'shop on main';\n");
  writeFileSync(
    path.join(root, `.${brand.executableName}`, 'project.json'),
    `${JSON.stringify(
      {
        version: 1,
        name: 'shop',
        environments: [{ key: 'local', name: 'Local', tag: 'local' }],
        review: { repository: 'github.com/acme/shop' },
      },
      null,
      2,
    )}\n`,
  );
  git(root, 'add', '--all');
  git(root, 'commit', '--quiet', '--message', 'The shop');
  git(root, 'remote', 'add', 'origin', remote);
  git(root, 'push', '--quiet', 'origin', 'main');
  git(root, 'checkout', '--quiet', '-b', 'feature/refunds');
  writeFileSync(path.join(root, 'public', 'index.php'), "<?php echo 'shop with bulk refunds';\n");
  git(root, 'commit', '--quiet', '--all', '--message', 'Add bulk refunds');
  const head = git(root, 'rev-parse', 'HEAD');
  git(root, 'push', '--quiet', 'origin', 'HEAD:refs/pull/128/head');
  git(root, 'checkout', '--quiet', 'main');
  git(root, 'branch', '--quiet', '-D', 'feature/refunds');
  return { root, head };
}

/** Signs in through the core's device flow against the fake, which approves on the first poll. */
async function signIn(core: CoreClient): Promise<void> {
  const done = new Promise<void>((resolve, reject) => {
    const off = core.on('accounts.signIn.changed', (change) => {
      if (change.state === 'waiting' || change.state === 'slowDown') return;
      off();
      if (change.state === 'done') resolve();
      else reject(new Error(`The sign-in ended ${change.state}`));
    });
  });
  await core.accounts.signIn.start({ kind: 'github' });
  await done;
}

async function seedProject(core: CoreClient, pick: PickPaths, root: string): Promise<string> {
  await pick('project', [root]);
  return (await core.projects.create({ rootPath: root })).id;
}

/** Skips the test while the core doesn't run branches yet (WP 13.7 answers sites.branches.*; before it, UNSUPPORTED). */
async function needRunBranchCore(core: CoreClient, projectId: string): Promise<void> {
  const served = await core.sites.branches.get({ projectId, branch: 'pr-128' }).then(
    () => true,
    // The client rejects with the core's SuiteError, a plain object with a `code`.
    (error: unknown) => (error as { code?: unknown } | null)?.code !== 'UNSUPPORTED',
  );
  test.skip(!served, 'The core answers UNSUPPORTED for sites.branches.*: it needs WP 13.7.');
}

/** Removes the branch site the test ran (its processes, worktree and database), so its ports are free again. */
async function removeBranchSite(core: CoreClient, projectId: string): Promise<void> {
  const site = await core.sites.branches.get({ projectId, branch: 'pr-128' }).catch(() => null);
  if (!site) return;
  const plan = await core.sites.branches.plan({ kind: 'remove', siteId: site.id });
  const done = new Promise<void>((resolve) => {
    const off = core.on('sites.branches.finished', ({ siteId }) => {
      if (siteId !== site.id) return;
      off();
      resolve();
    });
  });
  await core.sites.branches.apply({
    planId: plan.planId,
    ...(plan.approval.typedText === null ? {} : { typed: plan.approval.typedText }),
  });
  await done;
}

test("Run locally runs #128 as a branch site through sites' dialog, and its check run names the served commit", async ({
  page,
  core,
  github,
  pick,
}) => {
  const review = pagesFor(page).review;
  const { root, head } = fixtureRepository();
  github.push('shop', 128, head);
  await signIn(core);
  const projectId = await seedProject(core, pick, root);
  await needRunBranchCore(core, projectId);
  await page.getByTestId('projects.picker.trigger').click();
  await page.getByTestId(`projects.picker.project.${projectId}`).click();

  try {
    await review.show();
    await expect(review.repoPicker).toContainText('acme/shop');
    await review.open(128);
    await review.start();
    await expect(page.getByTestId('review.target.url')).toBeVisible();
    const runLocally = page.getByTestId('review.target.runLocally');
    test.skip(
      (await runLocally.count()) === 0,
      'sites registers sites.runBranch with its Run branch dialog in WP 13.12',
    );

    await runLocally.click();
    const dialog = page.getByTestId('sites.branch.dialog');
    await expect(dialog).toBeVisible();
    await expect(page.getByTestId('sites.branch.branch')).toHaveValue('pr-128');
    await expect(page.getByTestId('sites.branch.plan.step.fetch')).toContainText('refs/pull/128/head');
    // Nothing runs on arrival: no branch site until Run.
    expect(await core.sites.branches.get({ projectId, branch: 'pr-128' })).toBeNull();

    await page.getByTestId('sites.branch.run').click();
    await expect(page.locator('[data-testid^="sites.branch.progress."]').first()).toBeVisible();
    if (await dialog.isVisible()) await page.keyboard.press('Escape');
    await review.show();
    // The target bar follows the run (a step with its progress), then serves the site.
    await expect(
      page.getByTestId('review.target.step').or(page.getByTestId('review.target.openSite')),
    ).toBeVisible();
    await expect(page.getByTestId('review.target.openSite')).toBeVisible({ timeout: 120_000 });
    const site = await core.sites.branches.get({ projectId, branch: 'pr-128' });
    expect(site?.branch?.head.sha).toBe(head);
    await expect(page.getByTestId('review.target.value')).toHaveText(site?.url ?? '');
    // It serves the tested commit, so there is nothing to start over at.
    await expect(page.getByTestId('review.target.served')).toHaveCount(0);

    await review.markAll('pass');
    await review.finish();
    await review.postAndWait();
    const runs = github.requests.filter((r) => r.method === 'POST' && CHECK_RUNS.test(r.path));
    expect(runs).toHaveLength(1);
    expect(runs[0]?.body).toMatchObject({ name: 'QA', head_sha: head, conclusion: 'success' });
  } finally {
    await removeBranchSite(core, projectId);
  }
});
