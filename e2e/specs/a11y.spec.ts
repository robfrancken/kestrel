import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';

import { expect, test } from '../fixtures/app';
import { pagesFor } from '../pages';
import { newQuery, openSqlite } from './helpers';

// WP 3.6 (acceptance criterion 1): axe-core over the main screens of the real desktop app, light and dark. The
// full screen-by-screen audit runs on the mock core (packages/app/test/browser/a11y); this one checks that the
// packaged renderer, real data and the native window add nothing serious.

async function seriousViolations(page: Page): Promise<string[]> {
  // Legacy mode: the default opens a helper page, which an Electron window can't.
  const results = await new AxeBuilder({ page }).setLegacyMode(true).analyze();
  return results.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map(
      (v) =>
        `${v.impact} ${v.id}: ${v.nodes
          .map((n) => n.target.join(' '))
          .slice(0, 3)
          .join(' | ')}`,
    );
}

test(
  'the explorer, a table, a query result and settings have no serious axe violations in light and dark',
  { tag: ['@APP-3'] },
  async ({ page, core, dataDir }) => {
    await openSqlite(page, core, dataDir);
    const { explorer, shell } = pagesFor(page);
    for (const theme of ['light', 'dark'] as const) {
      const dark = await page.evaluate(() => document.documentElement.classList.contains('dark'));
      if (dark !== (theme === 'dark'))
        await shell.runCommand('Toggle light and dark theme', 'app.toggleTheme');
      await expect(page.locator('html')).toHaveClass(theme === 'dark' ? /\bdark\b/ : /^(?!.*\bdark\b)/);

      await explorer.open('suite_customers');
      await expect(page.locator('[data-row="0"] [role="gridcell"]').first()).toBeVisible();
      expect(await seriousViolations(page), `table (${theme})`).toEqual([]);

      const editor = await newQuery(page);
      await editor.content.click();
      await page.keyboard.type('SELECT * FROM suite_customers;');
      await page.keyboard.press('ControlOrMeta+Enter');
      await expect(
        page.locator('[data-testid^="query.result."] [data-testid="grid.root"]').first(),
      ).toBeVisible();
      expect(await seriousViolations(page), `query result (${theme})`).toEqual([]);

      await page.keyboard.press('ControlOrMeta+Comma');
      await expect(page.getByTestId('settings.view')).toBeVisible();
      expect(await seriousViolations(page), `settings (${theme})`).toEqual([]);
      await page.keyboard.press('Escape');
    }
  },
);
