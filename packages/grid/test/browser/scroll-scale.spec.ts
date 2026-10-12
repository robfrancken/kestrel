/// <reference types="node" />
import { fileURLToPath } from 'node:url';

import { expect, test, type Page } from '@playwright/test';
import { createServer, type ViteDevServer } from 'vite';

// C2 fix G4 (DATA-1, issue #69): results taller than the browser's maximum element height scroll to their last
// row, by dragging the scrollbar to the bottom and with Mod+End. The canvas stays below the cap.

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

// Headless Chromium hides scrollbars by default; this spec drags one.
test.use({ launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] } });

const VIEWPORT = '[data-testid="grid.viewport"]';
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

async function open(page: Page, rows: number, zoom: number): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${baseUrl}?rows=${rows}&latency=0&rowNumbers=1`);
  // Zoom divides the browser's cap: at 2× (a Retina screen in the app) it is 16,777,216 CSS px, where #69 was seen.
  if (zoom !== 1) await page.evaluate((value) => (document.documentElement.style.zoom = String(value)), zoom);
  await expect(page.locator('[data-pane="scroll"] [data-row="0"] [role="gridcell"]').first()).toBeVisible();
}

/** The last row is rendered with its cells, numbered, and wholly inside the viewport (above any scrollbar). */
async function expectLastRowShown(page: Page, rows: number): Promise<void> {
  const last = page.locator(`[data-pane="scroll"] [data-row="${rows - 1}"]`);
  await expect(last.locator('[role="gridcell"]').first()).toBeVisible();
  await expect(page.locator('[data-pane="pinned"] [data-row="' + (rows - 1) + '"] [data-gutter]')).toHaveText(
    String(rows),
  );
  const rendered = await page
    .locator('[data-pane="scroll"] [data-row]')
    .evaluateAll((els) => Math.max(...els.map((el) => Number(el.getAttribute('aria-rowindex')))));
  expect(rendered).toBe(rows + 1);
  const fits = await page.locator(VIEWPORT).evaluate((viewport: HTMLElement, index) => {
    const row = viewport.querySelector(`[data-pane="scroll"] [data-row="${index}"]`)!.getBoundingClientRect();
    const box = viewport.getBoundingClientRect();
    // Rects are in zoomed pixels, clientHeight in the element's own: scale it to the rect.
    const scale = box.height / viewport.offsetHeight;
    return { rowBottom: row.bottom, viewBottom: box.top + viewport.clientHeight * scale };
  }, rows - 1);
  expect(fits.rowBottom).toBeLessThanOrEqual(fits.viewBottom + 0.5);
  expect(fits.rowBottom).toBeGreaterThan(fits.viewBottom - 2);
}

for (const [rows, zoom] of [
  [1_000_000, 1],
  [1_000_000, 2],
  [30_000_000, 1],
] as const) {
  const label = `${rows.toLocaleString('en')} rows at ${zoom}×`;

  test(`${label}: the canvas stays below the browser's cap`, async ({ page }) => {
    await open(page, rows, zoom);
    const height = await page.locator(VIEWPORT).evaluate((viewport) => viewport.scrollHeight);
    expect(height).toBeLessThanOrEqual(8_000_100);
    expect(height).toBeGreaterThan(1_000_000);
  });

  test(`${label}: dragging the scrollbar to the bottom shows the last row`, async ({ page }) => {
    await open(page, rows, zoom);
    // A styled scrollbar is a classic one, with a draggable thumb, on every platform (macOS overlays take no width).
    await page.addStyleTag({
      content: `${VIEWPORT}::-webkit-scrollbar { width: 14px; height: 14px; }
        ${VIEWPORT}::-webkit-scrollbar-thumb { background: gray; min-height: 40px; }`,
    });
    const box = (await page.locator(VIEWPORT).boundingBox())!;
    const bar = await page
      .locator(VIEWPORT)
      .evaluate((viewport: HTMLElement) => viewport.offsetWidth - viewport.clientWidth);
    expect(bar).toBeGreaterThan(0);
    // The thumb sits at the top of the track; drag it past the bottom of the viewport.
    const x = box.x + box.width - bar / 2;
    await page.mouse.move(x, box.y + 20);
    await page.mouse.down();
    await page.mouse.move(x, box.y + box.height / 2, { steps: 5 });
    await page.mouse.move(x, box.y + box.height + 200, { steps: 5 });
    await page.mouse.up();
    await expect
      .poll(() =>
        page
          .locator(VIEWPORT)
          .evaluate((viewport) => viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop),
      )
      .toBeLessThan(1);
    await expectLastRowShown(page, rows);
  });

  test(`${label}: Mod+End shows the last row, Mod+Home the first`, async ({ page }) => {
    await open(page, rows, zoom);
    const grid = page.getByRole('grid');
    await grid.focus();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press(`${MOD}+End`);
    await expectLastRowShown(page, rows);
    const id = await grid.getAttribute('aria-activedescendant');
    expect(id).toBeTruthy();
    await expect(page.locator(`[id="${id}"]`)).toBeVisible();
    await page.keyboard.press(`${MOD}+Home`);
    await expect(page.locator('[data-pane="scroll"] [data-row="0"] [role="gridcell"]').first()).toBeVisible();
    expect(await page.locator(VIEWPORT).evaluate((viewport) => viewport.scrollTop)).toBe(0);
  });
}
