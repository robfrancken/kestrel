import { expect } from '../fixtures/app';
import { pagesFor } from '../pages';
import { signIn, test } from './review-github';
import { fixtureRepository, needRunBranchCore, removeBranchSite, seedProject } from './review-sites';

// Review design §5.2, e2e for WP 14.7: Run locally through sites. A Project from a fixture repository whose local bare
// remote has refs/pull/128/head (the fake GitHub serves acme/shop's #128, so the fixture uses its number, not the
// spec's #1; the fake's head is moved to the fixture's commit). Run locally opens sites' Run branch dialog pre-filled
// with pr-128 and refs/pull/128/head, and nothing runs until Run; after Run the session's target bar follows the
// progress, then shows Open site; the check run names the commit the branch site serves. Needs a real PHP on this
// machine for the site (`php-local`), git, the core's run branch (WP 13.7) and sites' Run branch dialog (WP 13.12):
// until those are in, the test skips.

test.use({ requires: ['php-local'] });

const CHECK_RUNS = /^\/repos\/acme\/shop\/check-runs$/;

test(
  "Run locally runs #128 as a branch site through sites' dialog, and its check run names the served commit",
  { tag: ['@REVIEW-5'] },
  async ({ page, core, github, pick }) => {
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
      await expect(review.status).toContainText('acme/shop');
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
      await pagesFor(page).sites.showPlan();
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
  },
);
