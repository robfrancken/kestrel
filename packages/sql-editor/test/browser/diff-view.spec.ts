import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

import { demoHarness } from './demo';

// <SqlDiffView> in Chromium (WP 5.12, PR 6): the demo harness with ?diff=1. Happy-dom has no cascade, so this is
// where the token marks are seen to win over @codemirror/merge's own colours, in light and in dark.

const demo = demoHarness();

/** What `var(--token)` resolves to as a background on this page. */
const tokenColour = (page: Page, token: string): Promise<string> =>
  page.evaluate((name) => {
    const probe = document.body.appendChild(document.createElement('div'));
    probe.style.backgroundColor = `var(--${name})`;
    const colour = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return colour;
  }, token);

for (const theme of ['light', 'dark'] as const) {
  test(`marks differences with the theme's tokens on both sides, collapses and expands (${theme})`, async ({
    page,
  }, testInfo) => {
    const errors = await demo.open(page, `?diff=1${theme === 'dark' ? '&theme=dark' : ''}`);
    const left = page.locator('.cm-merge-a');
    const right = page.locator('.cm-merge-b');
    await expect(left.locator('.cm-content')).toHaveAttribute('aria-label', 'Source');
    await expect(right.locator('.cm-content')).toHaveAttribute('aria-label', 'Target');

    // The changed column on both sides; the dropped one only on the right, with a spacer facing it.
    await expect(left.locator('.cm-changedLine')).toHaveText(['  id bigint NOT NULL,']);
    await expect(right.locator('.cm-changedLine')).toHaveText([
      '  id integer NOT NULL,',
      '  legacy_code varchar(10),',
    ]);
    const changed = await tokenColour(page, 'warning-soft');
    const bar = await tokenColour(page, 'warning');
    for (const side of [left, right]) {
      await expect(side.locator('.cm-changedLine').first()).toHaveCSS('background-color', changed);
      await expect(side.locator('.cm-changedLineGutter').first()).toHaveCSS('background-color', bar);
    }

    // The unchanged run between the two changes is collapsed on both sides; a click opens it on both.
    await expect(left.locator('.cm-collapsedLines')).toHaveText(['8 unchanged lines']);
    await expect(right.locator('.cm-collapsedLines')).toHaveText(['8 unchanged lines']);
    await expect(left.locator('.cm-collapsedLines')).toHaveCSS(
      'background-color',
      await tokenColour(page, 'line-faint'),
    );
    await page.screenshot({ path: testInfo.outputPath(`sql-diff-view-${theme}.png`), fullPage: true });
    await left.locator('.cm-collapsedLines').click();
    await expect(page.locator('.cm-collapsedLines')).toHaveCount(0);
    await expect(left.getByText('note_11 text,')).toBeVisible();

    const results = await new AxeBuilder({ page }).include('[data-testid="sql-diff-view"]').analyze();
    const serious = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
    expect(serious.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
    expect(errors).toEqual([]);
  });
}
