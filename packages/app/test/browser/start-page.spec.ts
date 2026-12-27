import { expect, type Locator, type Page } from '@playwright/test';

import { leaveHome, type MockApp, openApp, runFromPalette, test } from './_harness';

// The database applet's start page (the list of databases since UI-4a, board NebList) in the browser: search,
// collapsing a group, "← Databases" from a connection and from the Add a database page, the first-run tiles and the
// paste-URL flow.

test.describe.configure({ timeout: 180_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

const SHOP = '0191f0a0-0000-7000-8000-00000000a001';
const LOCAL = '0191f0a0-0000-7000-8000-00000000a002';
const PROD_EU = '0191f0a0-0000-7000-8000-000000000001';
const STAGING_SHOP = '0191f0a0-0000-7000-8000-000000000002';
const DEV_MARIA = '0191f0a0-0000-7000-8000-000000000003';
const LOCAL_SQLITE = '0191f0a0-0000-7000-8000-000000000004';

const rows = (page: Page) => page.locator('[data-testid^="connections.tree.row."]');

test('search narrows the list by name, host or environment, and says when nothing matches', async ({
  page,
}) => {
  const errors: string[] = [];
  await openApp(page, app, { errors });
  await expect(rows(page)).toHaveCount(6);
  await expect(page.getByTestId('connections.welcome.summary')).toHaveText('4 saved connections.');

  await page.getByTestId('connections.welcome.search').fill('staging-db');
  await expect(rows(page)).toHaveCount(2);
  await page.getByTestId('connections.welcome.search').fill('production');
  await expect(rows(page)).toHaveCount(2);
  await expect(page.getByTestId(`connections.tree.row.${PROD_EU}`)).toBeVisible();
  await page.getByTestId('connections.welcome.search').fill('nothing like this');
  await expect(page.getByTestId('connections.tree.noMatches')).toBeVisible();
  await page.getByTestId('connections.tree.noMatches.clear').click();
  await expect(rows(page)).toHaveCount(6);
  expect(errors).toEqual([]);
});

// UI bug hunt, design question 9: a group's cards fill its width, edge to edge with its header.
test("a group's cards fill the group's width at 1440 px", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openApp(page, app);
  const header = await page.getByTestId(`connections.tree.row.${SHOP}`).boundingBox();
  const first = await page.getByTestId(`connections.tree.row.${PROD_EU}`).boundingBox();
  const last = await page
    .getByTestId('connections.tree.row.0191f0a0-0000-7000-8000-000000000002')
    .boundingBox();
  expect(Math.abs((first?.x ?? 0) - (header?.x ?? 0))).toBeLessThan(1);
  expect(
    Math.abs((last?.x ?? 0) + (last?.width ?? 0) - (header?.x ?? 0) - (header?.width ?? 0)),
  ).toBeLessThan(1);
  expect(last?.y).toBe(first?.y);
});

// The polish pass (2026-12-24): a heading's count ends where its cards' content does, not short of it, and the
// heading's + and ··· sit over its right end on hover instead of holding a gap open.
test("a group heading's count lines up with its cards, and its hover controls cover it", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openApp(page, app);
  const heading = page.getByTestId(`connections.tree.row.${SHOP}`);
  const count = heading.getByTestId('connections.tree.count');
  const card = page.getByTestId(`connections.tree.row.${STAGING_SHOP}`);
  const countBox = await count.boundingBox();
  const cardBox = await card.boundingBox();
  const paddingEnd = (locator: Locator) =>
    locator.evaluate((el) => parseFloat(getComputedStyle(el).paddingRight));
  const cardEnd = (cardBox?.x ?? 0) + (cardBox?.width ?? 0);
  const countEnd = (countBox?.x ?? 0) + (countBox?.width ?? 0);
  // Both boxes hold their padding: compare where their content ends.
  expect(Math.abs(countEnd - (await paddingEnd(count)) - (cardEnd - (await paddingEnd(card))))).toBeLessThan(
    1,
  );

  await heading.hover();
  await expect(count).toBeHidden();
  const addBox = await page.getByTestId(`connections.tree.add.${SHOP}`).boundingBox();
  expect((addBox?.x ?? 0) + (addBox?.width ?? 0)).toBeLessThanOrEqual(cardEnd);
  expect(addBox?.x ?? 0).toBeLessThan(countEnd);
});

test("with a slow core, a card's engine line waits for the engine's name, never showing its id", async ({
  page,
}) => {
  // Every core call takes up to 2 s here, so the shell takes longer to show than openApp waits.
  await page.goto(`${app.url}?scenario=slow`);
  await expect(page.getByTestId('shell.home')).toBeVisible({ timeout: 30_000 });
  await leaveHome(page);
  const about = page.getByTestId(`connections.tree.about.${PROD_EU}`);
  await expect(about).toBeVisible();
  const height = (await about.boundingBox())?.height;
  expect(['', 'PostgreSQL']).toContain(await about.textContent());
  await expect(about).toHaveText('PostgreSQL');
  expect((await about.boundingBox())?.height).toBe(height);
});

test('a group collapses from its header and stays collapsed after a reload', async ({ page }) => {
  await openApp(page, app);
  const group = page.getByTestId(`connections.tree.row.${SHOP}`);
  await expect(group).toHaveAttribute('aria-expanded', 'true');
  await group.click();
  await expect(group).toHaveAttribute('aria-expanded', 'false');
  await expect(rows(page)).toHaveCount(4);
  await page.keyboard.press('ArrowRight');
  await expect(group).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('ArrowLeft');
  await expect(group).toHaveAttribute('aria-expanded', 'false');

  await page.reload();
  await page.keyboard.press(
    (await page.evaluate(() => /Mac/.test(navigator.userAgent))) ? 'Meta+Alt+1' : 'Control+Alt+1',
  );
  await expect(page.getByTestId(`connections.tree.row.${SHOP}`)).toHaveAttribute('aria-expanded', 'false');
});

test('"← Databases" goes back to the list with the connection open, and the form page has a way back too', async ({
  page,
}) => {
  const errors: string[] = [];
  await openApp(page, app, { errors });
  await page.getByTestId(`connections.tree.name.${LOCAL_SQLITE}`).click();
  await expect(page.getByTestId('explorer.header.name')).toHaveText('local.sqlite');
  await page.getByTestId('explorer.back').click();
  await expect(page.getByTestId('connections.welcome')).toBeVisible();
  await page.getByTestId(`connections.tree.name.${LOCAL_SQLITE}`).click();
  await expect(page.getByTestId('explorer.header.name')).toHaveText('local.sqlite');

  // Editing the connection shows the form as a page in front of it; Back shows the connection again.
  await runFromPalette(page, 'edit connection');
  await expect(page.getByTestId('connections.form.title')).toHaveText('local.sqlite');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByTestId('connections.form.cancel')).toHaveText('← local.sqlite');
  await page.getByTestId('connections.form.cancel').click();
  await expect(page.getByTestId('explorer.header.name')).toHaveText('local.sqlite');
  expect(errors).toEqual([]);
});

test('the first run: No databases yet, and Add a database opens the form (board PatEmpty v2)', async ({
  page,
}) => {
  await openApp(page, app, { scenario: 'empty' });
  await expect(page.getByTestId('connections.firstRun').locator('h3')).toHaveText('No databases yet');
  const add = page.getByTestId('connections.firstRun.add');
  await add.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('connections.form.body')).toBeVisible();
});

// The keyboard hunt of 2026-11-18, finding 1: opening a database with Enter replaces the list, and focus goes to the
// database's tables, where the arrows work at once.
test('Enter on a card opens the database with focus on its tables', async ({ page }) => {
  await openApp(page, app);
  await page.getByTestId(`connections.tree.row.${LOCAL_SQLITE}`).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('explorer.header.name')).toHaveText('local.sqlite');
  const tables = page.getByTestId('explorer.tree');
  await expect(tables).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(tables).toHaveAttribute('aria-activedescendant', /^explorer-node-/);
});

// Finding 2: on a card the arrows follow the grid as drawn, Left and Right along its line, Up and Down by column.
test('the arrows follow the card grid: along a line, then down a column', async ({ page }) => {
  const row = (id: string) => page.getByTestId(`connections.tree.row.${id}`);
  const press = async (key: string, id: string): Promise<void> => {
    await page.keyboard.press(key);
    await expect(row(id)).toBeFocused();
  };
  // Two cards a line: Down from a card with none below goes on to the next heading.
  await page.setViewportSize({ width: 1440, height: 900 });
  await openApp(page, app);
  await row(SHOP).focus();
  await press('ArrowDown', PROD_EU);
  await press('ArrowRight', STAGING_SHOP);
  await press('ArrowRight', STAGING_SHOP);
  await press('ArrowDown', LOCAL);
  await press('ArrowDown', DEV_MARIA);
  await press('ArrowRight', LOCAL_SQLITE);
  await press('ArrowLeft', DEV_MARIA);
  await press('ArrowUp', LOCAL);

  // One card a line: Down goes down the column and Right stays.
  await page.setViewportSize({ width: 640, height: 900 });
  await expect
    .poll(async () => (await row(STAGING_SHOP).boundingBox())?.x)
    .toBe((await row(PROD_EU).boundingBox())?.x);
  await row(PROD_EU).focus();
  await press('ArrowDown', STAGING_SHOP);
  await press('ArrowRight', STAGING_SHOP);
  await press('ArrowUp', PROD_EU);
});

// Finding 6: "Bring them in" goes once asked, so cancelling its wizard hands focus to the ··· that still offers it.
test('cancelling Bring them in gives focus to the ··· that still offers the import', async ({ page }) => {
  await openApp(page, app);
  await page.getByTestId('connections.importNotice.action').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByTestId('connections.importNotice')).toHaveCount(0);
  await expect(page.getByTestId('connections.welcome.header.more')).toBeFocused();
});

// The hunt's design question: ⌘N inside an open database shows Add a database, and Escape or Cancel comes back to the
// database and its tabs, with focus in it.
test('Add a database from an open database comes back to it and its tab on Escape or Cancel', async ({
  page,
}) => {
  await openApp(page, app);
  const mod = (await page.evaluate(() => /Mac/.test(navigator.userAgent))) ? 'Meta' : 'Control';
  await page.getByTestId(`connections.tree.name.${LOCAL_SQLITE}`).click();
  await page.getByTestId('explorer.tree').getByText('audit_log', { exact: true }).dblclick();
  const tab = page.getByRole('tab', { name: /audit_log/ });
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  for (const close of ['Escape', 'cancel'] as const) {
    await page.keyboard.press(`${mod}+N`);
    await expect(page.getByTestId('connections.form.cancel')).toHaveText('← local.sqlite');
    if (close === 'Escape') await page.keyboard.press('Escape');
    else await page.getByTestId('connections.form.cancel').click();
    await expect(page.getByTestId('connections.form')).toHaveCount(0);
    await expect(page.getByTestId('explorer.header.name')).toHaveText('local.sqlite');
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('explorer.tree')).toBeFocused();
  }
});
