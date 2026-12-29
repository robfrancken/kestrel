/// <reference types="node" />
import { fileURLToPath } from 'node:url';

import { expect, test, type Page } from '@playwright/test';
import { createServer, type ViteDevServer } from 'vite';

// The demo in light and dark, compact and comfortable (WP 1.9 acceptance criterion 9; screenshots go to
// test-results/grid/), and the header's pointer interactions in a real browser (criterion 7).

let server: ViteDevServer;
let baseUrl: string;

test.beforeAll(async () => {
  // Port 0: the OS picks a free port, so parallel worktrees never collide (spec 04 §2.4).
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

async function open(page: Page, query: string): Promise<string[]> {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(`${baseUrl}${query}`);
  await expect(page.locator('[data-pane="scroll"] [data-row="0"] [role="gridcell"]').first()).toBeVisible();
  await expect(page.locator('[data-row][data-placeholder]')).toHaveCount(0);
  return errors;
}

const lastEvent = async (page: Page): Promise<string> =>
  (await page.getByTestId('demo.lastEvent').textContent()) ?? '';
const headerCell = (page: Page, key: string) =>
  page.locator(`[data-testid="grid.header.cell"][data-column="${key}"]`);

for (const theme of ['light', 'dark'] as const)
  for (const density of ['compact', 'comfortable'] as const)
    test(`screenshot: ${theme}, ${density} (criterion 9)`, async ({ page }, testInfo) => {
      const errors = await open(page, `?theme=${theme}&density=${density}&rowNumbers=1&latency=0`);
      const rowHeight = await page
        .locator('[data-pane="scroll"] [data-row="0"]')
        .evaluate((row) => row.getBoundingClientRect().height);
      expect(rowHeight).toBe(density === 'compact' ? 31 : 36);
      expect(await page.evaluate(() => document.documentElement.classList.contains('dark'))).toBe(
        theme === 'dark',
      );
      await page.screenshot({ path: testInfo.outputPath(`grid-${theme}-${density}.png`) });
      expect(errors).toEqual([]);
    });

test('NULL and the empty string look different in the browser (criterion 3)', async ({ page }) => {
  await open(page, '?latency=0');
  const nul = page.locator('[data-cell].is-null').first();
  const empty = page.locator('[data-cell].is-empty').first();
  await expect(nul).toBeVisible();
  await expect(empty).toBeAttached();
  const look = (cell: typeof nul) =>
    cell.evaluate((element) => {
      const style = getComputedStyle(element);
      return `${style.borderTopWidth} ${style.color} ${element.textContent}`;
    });
  expect(await look(nul)).not.toBe(await look(empty));
});

test('the type name sits on its own line below the column name, inside the header (WP 1.9 §3)', async ({
  page,
}) => {
  await open(page, '?latency=0');
  for (const key of ['id', 'name']) {
    const cell = headerCell(page, key);
    const name = (await cell.locator('[data-part="name"]').boundingBox())!;
    const type = (await cell.locator('[data-part="type"]').boundingBox())!;
    const box = (await cell.boundingBox())!;
    expect(type.y).toBeGreaterThanOrEqual(name.y + name.height - 1);
    expect(type.x).toBeLessThan(name.x + 1);
    expect(type.y + type.height).toBeLessThanOrEqual(box.y + box.height + 0.5);
    expect(name.y).toBeGreaterThanOrEqual(box.y - 0.5);
  }
});

test('header: click sorts, the handle resizes, a drag reorders, the menu hides (criterion 7)', async ({
  page,
}) => {
  const errors = await open(page, '?latency=0');

  await headerCell(page, 'name').locator('[data-part="name"]').click();
  expect(await lastEvent(page)).toBe('sort-change {"sort":[{"column":"name","direction":"asc"}]}');
  await expect(headerCell(page, 'name').locator('[data-sort="asc"]')).toBeVisible();

  // The column starts at its content's width; the drag adds 60 px to it.
  const start = Math.round((await headerCell(page, 'name').boundingBox())!.width);
  const handle = headerCell(page, 'name').getByTestId('grid.header.resize');
  const box = (await handle.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2, { steps: 5 });
  await page.mouse.up();
  expect(await lastEvent(page)).toBe(`column-resize {"column":"name","width":${start + 60}}`);
  expect((await headerCell(page, 'name').boundingBox())!.width).toBe(start + 60);

  // Dropped on the right half of `active`, which is as wide as its content.
  const active = (await headerCell(page, 'active').boundingBox())!;
  await headerCell(page, 'name').dragTo(headerCell(page, 'active'), {
    targetPosition: { x: active.width - 4, y: 10 },
  });
  expect(await lastEvent(page)).toMatch(/^column-reorder \{"order":\["id","email","active","name",/);

  await headerCell(page, 'email').hover();
  await headerCell(page, 'email').getByTestId('grid.header.menu').click();
  await page.getByTestId('grid.columnMenu.hide').click();
  expect(await lastEvent(page)).toBe('column-visibility {"hidden":["email"]}');
  await expect(headerCell(page, 'email')).toHaveCount(0);

  // Pin a column from its menu (DATA-5): it moves into the frozen pane, left of the scrolling columns.
  await headerCell(page, 'active').hover();
  await headerCell(page, 'active').getByTestId('grid.header.menu').click();
  await page.getByTestId('grid.columnMenu.pin').click();
  expect(await lastEvent(page)).toBe('column-pin {"pinned":["id","active"]}');
  await expect(page.locator('.grid-header-frozen [data-column="active"]')).toHaveCount(1);
  expect(errors).toEqual([]);
});

test('columns narrower than the grid keep their widths, and the spare width stays empty as it resizes', async ({
  page,
}) => {
  const errors = await open(page, '?latency=0&rows=1000&columns=4&rowNumbers=1');
  const viewport = page.getByTestId('grid.viewport');
  // The space between the last column's right edge and the viewport's inner right edge, and any sideways scroll.
  const fit = () =>
    viewport.evaluate((el) => {
      const cells = [...el.querySelectorAll('[data-testid="grid.header.cell"]')];
      const right = Math.max(...cells.map((cell) => cell.getBoundingClientRect().right));
      const edge = el.getBoundingClientRect().left + el.clientLeft + el.clientWidth;
      return { gap: Math.round(edge - right), overflow: el.scrollWidth - el.clientWidth };
    });
  const widths = () =>
    viewport.evaluate((el): Record<string, number> =>
      Object.fromEntries(
        [...el.querySelectorAll<HTMLElement>('[data-testid="grid.header.cell"]')].map(
          (cell): [string, number] => [
            cell.dataset['column'] ?? '',
            Math.round(cell.getBoundingClientRect().width),
          ],
        ),
      ),
    );
  const spare = async () => {
    const { gap, overflow } = await fit();
    return gap > 0 && overflow === 0;
  };

  await expect.poll(spare).toBe(true);
  const sized = await widths();
  for (const width of [900, 1600, 1280]) {
    await page.setViewportSize({ width, height: 720 });
    await expect.poll(spare).toBe(true);
    expect(await widths()).toEqual(sized);
  }
  // Content widths are never emitted as widths the owner would save.
  expect(await lastEvent(page)).toBe('');

  // A user resize sets that column's width; the other columns keep theirs.
  const before = Math.round((await headerCell(page, 'name').boundingBox())!.width);
  const handle = headerCell(page, 'name').getByTestId('grid.header.resize');
  const box = (await handle.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2, { steps: 5 });
  await page.mouse.up();
  expect(await lastEvent(page)).toBe(`column-resize {"column":"name","width":${before + 60}}`);
  expect(await widths()).toEqual({ ...sized, name: before + 60 });
  await expect.poll(spare).toBe(true);

  // Hiding a column leaves the others as they are.
  await headerCell(page, 'email').hover();
  await headerCell(page, 'email').getByTestId('grid.header.menu').click();
  await page.getByTestId('grid.columnMenu.hide').click();
  await expect(headerCell(page, 'email')).toHaveCount(0);
  const shown: Record<string, number> = { ...sized, name: before + 60 };
  delete shown['email'];
  expect(await widths()).toEqual(shown);
  expect(errors).toEqual([]);
});
