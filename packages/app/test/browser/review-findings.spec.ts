import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

import { openApp, test, type MockApp } from './_harness';

// WP 14.14b (capture and snapshot design §8.3, §14; REVIEW-26) on the mock's `review` scenario: #128 tested at a URL,
// its refunds step captured in the review window, then File a finding… from that step; the finding view with its
// screenshot and capture; Preview as a comment and as an issue (its title and the Issues warning) before Post, and the
// posted issue listed. On a branch site (Run locally), Track database changes shows the step snapshot's progress, and
// Cancel stops it. Keyboard-only, axe, and screenshots in Graphite and Graphite Light to test-results/.

test.describe.configure({ timeout: 120_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

const SHOP = '0191f0a0-0000-7000-8000-00000000b001';
const REFUNDS = 'refunds';
const TARGET = 'https://staging.acme.test/orders?page=2';

async function openSession(page: Page, settings: Record<string, unknown> = {}): Promise<void> {
  await openApp(page, app, { scenario: 'review', settings });
  await page.getByTestId('projects.picker.trigger').click();
  await page.getByTestId(`projects.picker.project.${SHOP}`).click();
  await page.getByTestId('shell.switcher.review').click();
  await page.getByTestId('review.pulls.item.128').click();
  await page.getByTestId('review.session.start').click();
  await expect(page.getByTestId('review.checklist')).toBeVisible();
}

/** #128 at a URL, its refunds step captured, then filed as a finding. */
async function fileFinding(page: Page, settings: Record<string, unknown> = {}): Promise<void> {
  await openSession(page, settings);
  await page.getByTestId('review.target.url').click();
  await page.getByTestId('review.target.urlInput').fill(TARGET);
  await page.getByTestId('review.target.save').click();
  await page.getByTestId('review.target.openWindow').click();
  await page.getByTestId(`review.step.${REFUNDS}.pass`).focus();
  await page.getByTestId('review.window.capture').click();
  await expect(page.getByTestId(`review.step.${REFUNDS}.capture`)).toBeVisible();
  await page.getByTestId(`review.step.${REFUNDS}.finding`).click();
  await expect(page.getByTestId('review.finding.file.bundled.screenshot')).toContainText('newest screenshot');
  await page.getByTestId('review.finding.file.titleInput').fill('Refunding two orders fails');
  await page
    .getByTestId('review.finding.file.description')
    .fill('Refund #1042, then #1043: the second spins.');
  await page.getByTestId('review.finding.file.submit').click();
  await expect(page.getByTestId('review.finding.view.title')).toHaveText('Refunding two orders fails');
}

/** Serious axe violations, within `include` when a dialog is open over the page (as review.spec.ts checks). */
const serious = async (page: Page, include?: string): Promise<string[]> => {
  const builder = new AxeBuilder({ page });
  const results = await (include ? builder.include(include) : builder).analyze();
  return results.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
};

test('files a finding from a captured step, previews it before Post, and lists what was posted', async ({
  page,
}) => {
  await fileFinding(page);
  await expect(page.getByTestId('review.finding.view.evidence')).toContainText('screenshot');
  await expect(page.getByTestId('review.finding.diff.state')).toContainText('no branch database');

  await page.getByTestId('review.finding.preview.comment').click();
  await expect(page.getByTestId('review.finding.preview.body')).toContainText('Refunding two orders fails');
  await expect(page.getByTestId('review.finding.preview.title')).toHaveCount(0);
  await page.getByTestId('review.finding.preview.issue').click();
  await expect(page.getByTestId('review.finding.preview.title')).toHaveText('Refunding two orders fails');
  await expect(page.getByTestId('review.finding.preview.warning.issuesPermission')).toBeVisible();
  await page.getByTestId('review.finding.postConfirm').click();
  await expect(page.getByTestId('review.finding.posted')).toContainText('An issue');

  await page.getByTestId('review.finding.close').click();
  await expect(page.locator('[data-testid^="review.findings."][data-testid$=".open"]')).toHaveCount(1);
});

// Hunt 6 F6: the screenshot viewer opened from a finding is above it, so its buttons take the clicks, and the finding
// is usable again once it closes.
test('opens the screenshot from a finding above the finding', async ({ page }) => {
  await fileFinding(page);
  await page.getByTestId('review.finding.view.screenshotTile').click();
  const viewer = page.getByTestId('review.evidence.viewer');
  await expect(viewer).toBeVisible();
  const onTop = await viewer.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return hit !== null && element.contains(hit);
  });
  expect(onTop).toBe(true);
  await page.getByTestId('review.evidence.close').click();
  await expect(viewer).toBeHidden();
  await page.getByTestId('review.finding.preview.comment').click();
  await expect(page.getByTestId('review.finding.preview.body')).toContainText('Refunding two orders fails');
});

test('works from the keyboard alone', async ({ page }) => {
  await fileFinding(page);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('review.finding.view')).toBeHidden();
  const open = page.locator('[data-testid^="review.findings."][data-testid$=".open"]').first();
  await open.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('review.finding.view')).toBeVisible();
  await page.getByTestId('review.finding.preview.comment').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('review.finding.preview.body')).toBeVisible();
});

test('on a branch site, tracks database changes with the step snapshot’s progress, and Cancel stops it', async ({
  page,
}) => {
  await openSession(page);
  const runLocally = page.getByTestId('review.target.runLocally');
  test.skip((await runLocally.count()) === 0, 'sites registers sites.runBranch in its Phase 2 UI');
  await runLocally.click();
  await page.getByTestId('sites.branch.run').click();
  await expect(page.locator('[data-testid^="sites.branch.progress."]').first()).toBeVisible();
  if (await page.getByTestId('sites.branch.dialog').isVisible()) await page.keyboard.press('Escape');
  await page.getByTestId('shell.switcher.review').click();
  await expect(page.getByTestId('review.target.site')).toBeVisible();

  await expect(page.getByTestId('review.findings.track')).toHaveAttribute('data-state', 'checked');
  await page.getByTestId(`review.step.${REFUNDS}.pass`).focus();
  await expect(page.getByTestId('review.findings.progress')).toBeVisible();
  await page.getByTestId('review.findings.cancelSnapshot').click();
  await expect(page.getByTestId('review.findings.tracking')).toContainText('didn’t finish');
});

for (const [theme, kind] of [
  ['graphite', 'dark'],
  ['graphite-light', 'light'],
] as const) {
  test(`axe and screenshots (${theme})`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: kind, reducedMotion: 'reduce' });
    const pick = kind === 'dark' ? 'appearance.darkTheme' : 'appearance.lightTheme';
    await fileFinding(page, { 'appearance.theme': kind, [pick]: theme });
    await page.getByTestId('review.finding.preview.issue').click();
    await expect(page.getByTestId('review.finding.preview.body')).toBeVisible();
    expect(await serious(page, '[data-testid="review.finding.view"]')).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath(`review-finding-${theme}.png`) });
    await page.getByTestId('review.finding.close').click();
    await expect(page.getByTestId('review.finding.view')).toBeHidden();
    await expect(
      page.locator('[data-state="open"][role="dialog"], [data-slot="dialog-overlay"]'),
    ).toHaveCount(0);
    await expect(page.getByTestId('review.findings.list')).toBeVisible();
    // The session panel, where the findings are: the pull list's own dark-theme contrast isn't this package's.
    expect(await serious(page, '[data-testid="review.session"]')).toEqual([]);
    await page.getByTestId('review.findings').scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath(`review-findings-${theme}.png`) });
  });
}
