import { expect } from '../fixtures/app';
import { pagesFor } from '../pages';
import { confirmPrompts, stubMessageBoxes } from './helpers';
import { signIn, test } from './review-github';
import { fixtureRepository, needRunBranchCore, removeBranchSite, seedProject } from './review-sites';

// Review Phase 3 plan §3.6 (WP 14.16, REVIEW-25, RV18): test personas and base vs branch side by side. The fixture's
// project file lists one persona, Admin, and commits a login command that prints a one-time login URL: the branch
// site's own address (its .env's APP_URL, which the branch run writes) with the persona. #128 runs as a branch site;
// Open as… → Admin opens a review window signed in as Admin, whose login URL no renderer ever sees. Compare with base
// runs main as pr-128-base through sites' Run branch dialog, then opens both side by side; a capture takes both views.
// Main's "Run a program?" box (the recipe's lines, the login's among them) is stubbed and answered Run. Needs a real
// PHP (`php-local`) and the core's run branch (WP 13.7). Run by the daily dev run only.

test.use({ requires: ['php-local'] });

/** Prints the site's own address with the persona: what a team's dev-only login command would print, signed. */
const LOGIN = `<?php
preg_match('/^APP_URL=(.*)$/m', (string) file_get_contents(__DIR__ . '/.env'), $found);
echo rtrim(trim($found[1] ?? '', "\\"' "), '/') . '/?as=' . $argv[1] . '&signature=s3cret', PHP_EOL;
`;

test(
  'signs a review window in as a persona, and compares the branch with its base side by side',
  { tag: ['@REVIEW-25'] },
  async ({ page, core, github, pick, app }) => {
    const review = pagesFor(page).review;
    await stubMessageBoxes(app, { response: 0 });
    const { root, head } = fixtureRepository({
      sites: {
        personas: {
          list: [{ id: 'admin', label: 'Admin', detail: 'Every permission' }],
          login: ['{php}', 'login.php', '{persona}'],
        },
      },
      files: { 'login.php': LOGIN },
      local: { '.env': 'APP_URL=http://localhost\n' },
    });
    github.push('shop', 128, head);
    await signIn(core);
    const projectId = await seedProject(core, pick, root);
    await needRunBranchCore(core, projectId);
    await page.getByTestId('projects.picker.trigger').click();
    await page.getByTestId(`projects.picker.project.${projectId}`).click();
    const offPrompts = confirmPrompts(core);

    try {
      await review.show();
      await review.open(128);
      await review.start();
      await page.getByTestId('review.target.runLocally').click();
      await page.getByTestId('sites.branch.run').click();
      const dialog = page.getByTestId('sites.branch.dialog');
      if (await dialog.isVisible()) await page.keyboard.press('Escape');
      await review.show();
      await expect(page.getByTestId('review.target.openSite')).toBeVisible({ timeout: 120_000 });

      // Open as… → Admin: the window signs in through the login command, and says who it is.
      await page.getByTestId('review.target.openAs').click();
      await expect(page.getByTestId('review.target.openAs.admin')).toContainText('Every permission');
      await page.getByTestId('review.target.openAs.admin').click();
      await expect(page.getByTestId('review.window.persona')).toContainText('Signed in as Admin');
      const [admin] = await core.review.browser.list();
      expect(admin?.persona).toEqual({ id: 'admin', label: 'Admin' });
      expect(JSON.stringify(admin)).not.toContain('s3cret');

      // Compare with base: main runs as pr-128-base, then beside the branch, signed in as Admin too.
      await page.getByTestId('review.target.runBase').click();
      await expect(page.getByTestId('sites.branch.branch')).toHaveValue('pr-128-base');
      await page.getByTestId('sites.branch.run').click();
      if (await dialog.isVisible()) await page.keyboard.press('Escape');
      await review.show();
      await expect(page.getByTestId('review.target.compare')).toBeEnabled({ timeout: 120_000 });
      await page.getByTestId('review.target.compare').click();
      await expect(page.getByTestId('review.window.sync')).toBeVisible();
      await page.getByTestId('review.window.syncBase').click();

      await page.getByTestId('review.window.capture').click();
      const captures = page.locator('[data-testid$=".capture"][data-testid^="review.step."]').first();
      await expect(captures).toContainText('Branch');
      await expect(captures).toContainText('Base');
    } finally {
      offPrompts();
      for (const browser of await core.review.browser.list().catch(() => []))
        await core.review.browser.close({ browserId: browser.id }).catch(() => undefined);
      await removeBranchSite(core, projectId, 'pr-128-base');
      await removeBranchSite(core, projectId);
    }
  },
);
