import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

import { openApp, test, type MockApp } from './_harness';

// Review Phase 3 plan §3.2 (PR 11, REVIEW-19, REVIEW-20, REVIEW-21) on the mock's `review` scenario: #128 in product
// mode (plain words, details open, no commit, and the finish dialog's partialChecklist warning); in design mode, a
// mock-up overlaid on the review window and nudged by keyboard; an exploratory session with its timer, notes taken by
// keyboard (N, then 1–4 on a note's row) and its wrap-up previewed exactly as posted; axe; and screenshots in Graphite
// and Graphite Light.

test.describe.configure({ timeout: 120_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

const SHOP = '0191f0a0-0000-7000-8000-00000000b001';

async function openPull(page: Page, settings: Record<string, unknown> = {}): Promise<void> {
  await openApp(page, app, { scenario: 'review', settings });
  await page.getByTestId('projects.picker.trigger').click();
  await page.getByTestId(`projects.picker.project.${SHOP}`).click();
  await page.getByTestId('shell.switcher.review').click();
  await page.getByTestId('review.pulls.item.128').click();
  await expect(page.getByTestId('review.session.startCard')).toBeVisible();
}

async function startIn(page: Page, mode: 'qa' | 'design' | 'product'): Promise<void> {
  await page.getByTestId(`review.session.mode.${mode}`).click();
  await page.getByTestId('review.session.start').click();
  await expect(page.getByTestId('review.checklist')).toBeVisible();
}

async function startExploring(page: Page): Promise<void> {
  await page.getByTestId('review.checklist.picker').click();
  await page.getByTestId('review.checklist.explore').click();
  await page
    .getByTestId('review.explore.charter')
    .fill('Explore refunds with partial payments to find rounding errors');
  await page.getByTestId('review.explore.minutes').selectOption('30');
  await page.getByTestId('review.explore.use').click();
  await page.getByTestId('review.session.start').click();
  await expect(page.getByTestId('review.explore')).toBeVisible();
}

const MOCKUP = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

test('product mode words the results plainly, shows no commit, and warns that no QA check is posted', async ({
  page,
}) => {
  await openPull(page);
  await startIn(page, 'product');
  const steps = page.getByTestId('review.checklist.steps');
  await expect(steps).toContainText('Works');
  await expect(steps).toContainText('Doesn’t work');
  await expect(steps).not.toContainText('Pass');
  await expect(page.getByTestId('review.session.head')).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(page.getByTestId('review.finish.warning.partialChecklist')).toContainText(
    'no QA check is posted',
  );
});

test('in design mode, overlays a mock-up on the review window and nudges it by keyboard', async ({
  page,
}) => {
  await openPull(page);
  await startIn(page, 'design');
  await page.getByTestId('review.target.url').click();
  await page.getByTestId('review.target.urlInput').fill('https://staging.acme.test/');
  await page.getByTestId('review.target.save').click();
  await page.getByTestId('review.target.openWindow').click();
  await page.getByTestId('review.overlay.file').setInputFiles({
    name: 'mock-up.png',
    mimeType: 'image/png',
    buffer: MOCKUP,
  });
  await expect(page.getByTestId('review.overlay.opacity')).toBeVisible();
  await page.getByTestId('review.overlay.controls').focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Shift+ArrowDown');
  await expect(page.getByTestId('review.overlay.offset')).toHaveText('1, 10 px');
  // REVIEW-20 (#638): Difference blends the mock-up, and O hides it and shows it again, keeping its place.
  await page.getByTestId('review.overlay.difference').click();
  await expect(page.getByTestId('review.overlay.difference')).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByTestId('review.overlay.normal')).toHaveAttribute('aria-checked', 'false');
  await page.getByTestId('review.overlay.controls').focus();
  await page.keyboard.press('o');
  await expect(page.getByTestId('review.overlay.toggle')).toContainText('Show');
  await expect(page.getByTestId('review.overlay.offset')).toHaveText('1, 10 px');
  await page.keyboard.press('o');
  await expect(page.getByTestId('review.overlay.toggle')).toContainText('Hide');
  await page.getByTestId('review.overlay.remove').click();
  await expect(page.getByTestId('review.overlay.opacity')).toHaveCount(0);
});

test('explores #128: the timer, notes by keyboard, and a wrap-up previewed exactly as it posts', async ({
  page,
}) => {
  await openPull(page);
  await startExploring(page);
  await expect(page.getByTestId('review.explore.timer')).toContainText('0:00 of 30 min');
  await page.getByTestId('review.explore.timer.toggle').click();
  await expect(page.getByTestId('review.explore.timer.toggle')).toContainText('Pause');

  await page.getByTestId('review.explore.charterText').click();
  await page.keyboard.press('n');
  await expect(page.getByTestId('review.explore.note.text')).toBeFocused();
  await page.keyboard.type('Refunding 0.10 twice leaves 0.01 behind');
  await page.keyboard.press('ControlOrMeta+Enter');
  const note = page.locator('[data-testid^="review.explore.note."][data-kind]').first();
  await expect(note).toHaveAttribute('data-kind', 'note');
  await note.focus();
  await page.keyboard.press('1');
  await expect(note).toHaveAttribute('data-kind', 'bug');

  await page.getByTestId('review.explore.wrapUp').click();
  const summary = '@ana see ![the totals](https://evil.example/x.png)';
  await page.getByTestId('review.explore.summary').fill(summary);
  const preview = page.getByTestId('review.explore.preview');
  await expect(preview).toContainText(summary);
  await expect(preview).toContainText('Refunding 0.10 twice leaves 0.01 behind');
  await expect(preview.locator('img, a')).toHaveCount(0);
  await page.getByTestId('review.explore.post').click();
  await expect(page.getByTestId('review.explore.posted')).toBeVisible();
});

test('has no serious axe violations in an exploratory session and its wrap-up', async ({ page }) => {
  await openPull(page);
  await startExploring(page);
  await page.getByTestId('review.explore.note.text').fill('A question about rounding');
  await page.getByTestId('review.explore.note.save').click();
  const serious = async (include: string): Promise<string[]> =>
    (await new AxeBuilder({ page }).include(include).analyze()).violations
      .filter((v) => v.impact === 'serious' || v.impact === 'critical')
      .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
  expect(await serious('[data-testid="review.session"]')).toEqual([]);
  await page.getByTestId('review.explore.wrapUp').click();
  await expect(page.getByTestId('review.explore.preview')).toContainText('A question about rounding');
  expect(await serious('[data-testid="review.explore.wrapUpDialog"]')).toEqual([]);
});

for (const [theme, kind] of [
  ['graphite', 'dark'],
  ['graphite-light', 'light'],
] as const) {
  test(`screenshots (${theme})`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: kind, reducedMotion: 'reduce' });
    const pickTheme = kind === 'dark' ? 'appearance.darkTheme' : 'appearance.lightTheme';
    await openPull(page, { 'appearance.theme': kind, [pickTheme]: theme });
    await startExploring(page);
    await page.getByTestId('review.explore.note.text').fill('Refunding 0.10 twice leaves 0.01 behind');
    await page.getByTestId('review.explore.note.save').click();
    await expect(page.locator('[data-testid^="review.explore.note."][data-kind]')).toHaveCount(1);
    await page.screenshot({ path: testInfo.outputPath(`review-explore-${theme}.png`) });
    await page.getByTestId('review.explore.wrapUp').click();
    await expect(page.getByTestId('review.explore.preview')).toContainText('Refunding');
    await page.screenshot({ path: testInfo.outputPath(`review-explore-wrapup-${theme}.png`) });
  });
}
