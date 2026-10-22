import { expect, type Locator, type Page } from '@playwright/test';

import { leaveHome, openApp, runFromPalette, test, type MockApp } from './_harness';
import { cell, openSqlite, openTable } from './a11y/screens';

// WP 5.14 (split panes) in mock mode: a table and a query side by side, focus coming back where it was, the handle
// resizing and the layout coming back after a reload; a query moved to the pane before it still runs from its
// editor; a window too small for its panes shows one at a time; tabs dragged onto another strip, onto a pane's edge
// and into a pane. Light and dark screenshots of two and four panes and of a drop zone go to test-results/.

test.describe.configure({ timeout: 120_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

const pane = (page: Page, n: number) => page.getByTestId(`shell.pane.${n}`);
const editorIn = (page: Page, n: number) => pane(page, n).locator('[data-testid="query.editor"] .cm-content');
/** Ids more than one element of the page has. */
const duplicateIds = (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    const seen = new Map<string, number>();
    for (const el of document.querySelectorAll('[id]')) seen.set(el.id, (seen.get(el.id) ?? 0) + 1);
    return [...seen].filter(([, n]) => n > 1).map(([id]) => id);
  });
const focusIn = (page: Page, testId: string): Promise<boolean> =>
  page.evaluate((id) => !!document.activeElement?.closest(`[data-testid="${id}"]`), testId);

const tabsIn = (page: Page, n: number) => pane(page, n).getByTestId('shell.tabs').getByRole('tab');

/**
 * Drags a tab with the mouse and drops it on a drop zone, which only exists once the drag has started (so dragTo,
 * which needs its target first, can't). `before` runs over the zone, before the drop.
 */
async function dragToZone(
  page: Page,
  source: Locator,
  zone: string,
  before?: () => Promise<void>,
): Promise<void> {
  const from = await source.boundingBox();
  if (!from) throw new Error('the tab is not on screen');
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + 12, from.y + from.height / 2 + 12, { steps: 4 });
  const target = page.getByTestId(zone);
  await expect(target).toBeVisible();
  const to = await target.boundingBox();
  if (!to) throw new Error(`${zone} is not on screen`);
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 8 });
  await before?.();
  await page.mouse.up();
}

/** The table `customers` in pane 1 and a new query tab beside it in pane 2, which has focus. */
async function tableAndQuery(page: Page): Promise<void> {
  await openSqlite(page);
  await openTable(page, 'customers');
  await runFromPalette(page, 'New query tab');
  await expect(page.locator('[data-testid="query.editor"] .cm-content')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+\\');
  await expect(editorIn(page, 2)).toBeVisible();
  await expect(pane(page, 1).getByTestId('tableBrowser.tab')).toBeVisible();
}

test('a table and a query side by side: run, come back to the grid, resize and restore (PANE-1 to PANE-4)', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1400, height: 860 });
  await openApp(page, app);
  await tableAndQuery(page);
  expect(await duplicateIds(page)).toEqual([]);

  // Focus in the grid, then the query: ⌘1 puts it back in the grid.
  await pane(page, 1).locator('[data-row="1"] [role="gridcell"]').first().click();
  await editorIn(page, 2).click();
  await page.keyboard.type('select 1');
  await page.keyboard.press('ControlOrMeta+Shift+Enter');
  await expect(
    pane(page, 2).locator('[data-testid^="query.result."] [data-testid="grid.root"]').first(),
  ).toBeVisible();
  await expect(cell(page, 0).first()).toBeVisible();
  await page.keyboard.press('ControlOrMeta+1');
  await expect.poll(() => focusIn(page, 'shell.pane.1')).toBe(true);
  await expect.poll(() => focusIn(page, 'grid.root')).toBe(true);
  await expect(page.getByTestId('shell.split.announcer')).toHaveText('Pane 1 of 2: customers');

  await page.screenshot({ path: testInfo.outputPath('split-panes-two-light.png') });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.screenshot({ path: testInfo.outputPath('split-panes-two-dark.png') });
  await page.emulateMedia({ colorScheme: 'light' });

  // The handle resizes, and the layout comes back after a reload.
  const width = async () => Math.round((await pane(page, 1).boundingBox())?.width ?? 0);
  const before = await width();
  const box = await page.getByTestId('shell.split.handle.2').boundingBox();
  if (!box) throw new Error('no handle');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 120, box.y + box.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect.poll(width).toBeGreaterThan(before + 80);
  const after = await width();
  await page.waitForTimeout(1500);
  await page.reload();
  await expect(page.getByTestId('shell.root')).toBeVisible();
  await leaveHome(page);
  if ((await page.getByTestId('shell.sidebar').count()) === 0) await openSqlite(page);
  await expect(pane(page, 2).getByTestId('shell.tabs').getByRole('tab', { selected: true })).toContainText(
    'Query',
  );
  await expect(pane(page, 1).getByTestId('shell.tabs').getByRole('tab', { selected: true })).toContainText(
    'customers',
  );
  await expect.poll(async () => Math.abs((await width()) - after)).toBeLessThanOrEqual(2);
});

test('a query tab moved to the pane before it still runs from its editor (Review Focus 1)', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 860 });
  await openApp(page, app);
  await tableAndQuery(page);
  const tab = pane(page, 2).getByTestId('shell.tabs').getByRole('tab', { selected: true });
  const testId = await tab.getAttribute('data-testid');
  await tab.click({ button: 'right' });
  await page.getByTestId(`${testId}.menu.moveNext`).click();
  await expect(pane(page, 2)).toHaveCount(0);
  await expect(editorIn(page, 1)).toBeVisible();
  await editorIn(page, 1).click();
  await page.keyboard.type('select 2');
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(
    pane(page, 1).locator('[data-testid^="query.result."] [data-testid="grid.root"]').first(),
  ).toBeVisible();
});

test('a window too small for its panes shows one at a time, with the Panes menu (PANE-4)', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 860 });
  await openApp(page, app);
  await tableAndQuery(page);
  await page.setViewportSize({ width: 900, height: 700 });
  await page.keyboard.press('ControlOrMeta+Alt+B');
  await expect(page.getByTestId('shell.split.panes')).toHaveText('Pane 2 of 2');
  await expect(pane(page, 1)).toHaveCount(0);
  await page.getByTestId('shell.split.panes').click();
  await page.getByTestId('shell.split.panes.1').click();
  await expect(pane(page, 1).getByTestId('tableBrowser.tab')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+Alt+B');
  await page.setViewportSize({ width: 1400, height: 860 });
  await expect(pane(page, 2)).toBeVisible();
  await expect(page.getByTestId('shell.split.panes')).toHaveCount(0);
});

test('four panes, light and dark (PANE-5)', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1600, height: 960 });
  await openApp(page, app);
  await tableAndQuery(page);
  await runFromPalette(page, 'New query tab');
  await runFromPalette(page, 'Split down');
  await page.keyboard.press('ControlOrMeta+1');
  await runFromPalette(page, 'New query tab');
  await runFromPalette(page, 'Split down');
  await expect(pane(page, 4)).toBeVisible();
  expect(await duplicateIds(page)).toEqual([]);
  await page.screenshot({ path: testInfo.outputPath('split-panes-four-light.png') });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.screenshot({ path: testInfo.outputPath('split-panes-four-dark.png') });
});

test('drag a tab onto another strip, onto an edge to stack it, and into a pane, closing the one it leaves (PANE-1)', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1400, height: 860 });
  await openApp(page, app);
  await tableAndQuery(page);
  await runFromPalette(page, 'New query tab');
  await expect(tabsIn(page, 2)).toHaveCount(2);

  // Onto another strip: the new query goes before customers.
  await tabsIn(page, 2).last().dragTo(tabsIn(page, 1).first());
  await expect(tabsIn(page, 1)).toHaveCount(2);
  await expect(tabsIn(page, 1).first()).toContainText('Query');

  // Onto pane 1's bottom edge: pane 2's only tab stacks under pane 1, and pane 2 closes.
  await dragToZone(page, tabsIn(page, 2).first(), 'shell.pane.1.drop.bottom', async () => {
    await expect(page.getByTestId('shell.pane.1.drop.fill')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('split-panes-drop-light.png') });
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.screenshot({ path: testInfo.outputPath('split-panes-drop-dark.png') });
    await page.emulateMedia({ colorScheme: 'light' });
  });
  await expect(page.locator('[data-testid^="shell.pane."][data-pane-id]')).toHaveCount(2);
  const [top, bottom] = [await pane(page, 1).boundingBox(), await pane(page, 2).boundingBox()];
  expect(bottom && top && bottom.y > top.y + top.height / 2).toBe(true);
  await expect(tabsIn(page, 2)).toHaveCount(1);

  // Into pane 1: the stacked pane's only tab joins it, and the stacked pane closes.
  await dragToZone(page, tabsIn(page, 2).first(), 'shell.pane.1.drop.center');
  await expect(pane(page, 2)).toHaveCount(0);
  await expect(tabsIn(page, 1)).toHaveCount(3);
});
