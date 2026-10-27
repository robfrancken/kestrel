import { expect, test } from '../fixtures/app';
import { pagesFor } from '../pages';

// Capture and snapshot design §10.1 and §18 (WP 13.19d, SITES-19): Reset to clean state from the seeded snapshot. A
// branch site's migrate and seed leaves a snapshot labelled seeded; after the step changes its database, Reset to
// clean state restores that snapshot instead of migrating and seeding again, while the branch's migrations haven't
// changed. Pending until 13.19d (sites' seeded snapshot and Reset to clean state) is on dev: its steps are written here
// so the dev run picks them up then. Needs a real PHP (`php-local`) and git. Run by the daily dev run only.

test.use({ requires: ['php-local'] });

test.fixme(
  'Reset to clean state restores the seeded snapshot of a branch site whose migrations haven’t changed',
  { tag: ['@SITES-19'] },
  async ({ page, core }) => {
    // Pending: WP 13.19d. Once it lands: a Laravel branch site (as sites-requests.spec.ts makes one) whose migrate and
    // seed took a `seeded` snapshot; a row written behind the site's back; Reset to clean state from the branch line;
    // the row gone, the seeded rows back, and no migrate or seed step in the reset's progress.
    const { sites } = pagesFor(page);
    await sites.show();
    const [snapshot] = await core.snapshots.list({});
    expect(snapshot?.origin).toBe('seeded');
    await page.getByTestId('sites.branch.line.reset').click();
    await expect(sites.planStep('restoreSeeded')).toBeVisible({ timeout: 30_000 });
    await sites.branchRun.click();
    await expect(sites.branchOutcome).toContainText('reset', { timeout: 60_000 });
  },
);
