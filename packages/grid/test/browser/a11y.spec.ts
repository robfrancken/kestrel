/// <reference types="node" />
import { fileURLToPath } from 'node:url';

import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { createServer, type ViteDevServer } from 'vite';

// WP 1.9 acceptance criterion 8: an axe-core scan of the demo finds no serious or critical violations, in the
// light and dark themes, with rows selected and with the context menu open.

let server: ViteDevServer;
let baseUrl: string;

test.beforeAll(async () => {
  server = await createServer({
    configFile: fileURLToPath(new URL('../../vite.config.ts', import.meta.url)),
    server: { port: 0 },
    logLevel: 'error',
  });
  await server.listen();
  const url = server.resolvedUrls?.local[0];
  if (!url) throw new Error('The demo dev server did not report a URL.');
  baseUrl = url;
});

test.afterAll(async () => {
  await server.close();
});

async function open(page: Page, query: string): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${baseUrl}${query}`);
  await expect(page.locator('[data-pane="scroll"] [data-row="0"] [role="gridcell"]').first()).toBeVisible();
}

async function scan(page: Page, label: string) {
  const results = await new AxeBuilder({ page }).include('[data-testid="grid.root"]').analyze();
  const serious = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  const summary = results.violations.map((v) => `${v.impact} ${v.id} (${v.nodes.length})`);
  test.info().annotations.push({ type: `axe ${label}`, description: summary.join(', ') || 'no violations' });
  const detail = serious.map(
    (v) =>
      `${v.id}: ${v.help} [${v.nodes.length}]\n${v.nodes
        .slice(0, 3)
        .map((n) => `${n.html}\n  ${n.failureSummary}`)
        .join('\n')}`,
  );
  expect(detail.join('\n')).toBe('');
}

for (const theme of ['light', 'dark'] as const) {
  test(`the demo grid has no serious axe violations (${theme})`, async ({ page }) => {
    await open(page, `?rows=100000&latency=0&rowNumbers=1&theme=${theme}`);
    await scan(page, `${theme} initial`);

    const grid = page.getByRole('grid');
    await grid.focus();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Shift+ArrowRight');
    await page.keyboard.press('Shift+ArrowDown');
    await scan(page, `${theme} selected`);
  });
}

test('the open context menu has no serious axe violations', async ({ page }) => {
  await open(page, '?rows=1000&latency=0&rowNumbers=1');
  await page.locator('[data-row="2"] [role="gridcell"]').nth(1).click({ button: 'right' });
  await expect(page.getByTestId('grid.menu')).toBeVisible();
  const results = await new AxeBuilder({ page }).include('[data-testid="grid.menu"]').analyze();
  const serious = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(serious.map((v) => v.id)).toEqual([]);
});
