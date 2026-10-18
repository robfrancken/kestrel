import { expect, test, type Page } from '@playwright/test';

import { type MockApp, openApp, runFromPalette, startMockApp } from './_harness';

// The database applet's start page (start-page redesign, approved design of 2026-10-18) in the browser: search, the
// environment filter, collapsing a group, the recent cards' actions, the first-run tiles and the paste-URL flow.

test.describe.configure({ timeout: 180_000 });

let app: MockApp;
test.beforeAll(async () => {
  app = await startMockApp();
});
test.afterAll(async () => {
  await app.close();
});

const SHOP = '0191f0a0-0000-7000-8000-00000000a001';
const PROD_EU = '0191f0a0-0000-7000-8000-000000000001';
const LOCAL_SQLITE = '0191f0a0-0000-7000-8000-000000000004';

const rows = (page: Page) => page.locator('[data-testid^="connections.tree.row."]');

/** Opens local.sqlite from its name in the list, then closes it to come back to the start page. */
async function openAndCloseSqlite(page: Page): Promise<void> {
  await page.getByTestId(`connections.tree.name.${LOCAL_SQLITE}`).click();
  await expect(page.getByTestId('explorer.header.name')).toHaveText('local.sqlite');
  await runFromPalette(page, 'close connection');
  await expect(page.getByTestId('connections.welcome')).toBeVisible();
}

test('search and the environment filter narrow the list, hide the recents and say how many match', async ({
  page,
}) => {
  const errors: string[] = [];
  await openApp(page, app, { errors });
  await expect(page.getByTestId('connections.recent')).toBeVisible();
  await expect(rows(page)).toHaveCount(6);

  await page.getByTestId('connections.welcome.search').fill('staging-db');
  await expect(rows(page)).toHaveCount(2);
  await expect(page.getByTestId('connections.recent')).toHaveCount(0);
  await expect(page.getByTestId('connections.list.title')).toHaveText('Results');
  await expect(page.getByTestId('connections.list.count')).toHaveText('1 of 4');
  await page.getByTestId('connections.welcome.search.clear').click();
  await expect(rows(page)).toHaveCount(6);

  const production = page.getByTestId('connections.welcome.env.production');
  await expect(production).toHaveAttribute('aria-pressed', 'false');
  await production.focus();
  await page.keyboard.press('Space');
  await expect(production).toHaveAttribute('aria-pressed', 'true');
  await expect(rows(page)).toHaveCount(2);
  await expect(page.getByTestId(`connections.tree.row.${PROD_EU}`)).toBeVisible();
  await expect(page.getByTestId('connections.list.count')).toHaveText('1 of 4');
  await page.getByTestId('connections.welcome.env.all').click();
  await expect(rows(page)).toHaveCount(6);
  await expect(page.getByTestId('connections.recent')).toBeVisible();
  expect(errors).toEqual([]);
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

test("a recent card's actions open the connection, then a query tab or Open Anything", async ({ page }) => {
  const errors: string[] = [];
  await openApp(page, app, { errors });
  await openAndCloseSqlite(page);

  const card = page.getByTestId(`connections.recent.card.${LOCAL_SQLITE}`);
  await expect(card).toBeVisible();
  const newQuery = page.getByTestId(`connections.recent.${LOCAL_SQLITE}.newQuery`);
  await card.hover();
  await expect(newQuery).toBeVisible();
  await newQuery.click();
  await expect(page.getByTestId('explorer.header.name')).toHaveText('local.sqlite');
  await expect(page.locator('[data-testid^="shell.tab."][aria-selected="true"]')).toBeVisible();

  await runFromPalette(page, 'close connection');
  const browse = page.getByTestId(`connections.recent.${LOCAL_SQLITE}.browse`);
  // Keyboard: the actions show while the card has focus.
  await page.getByTestId(`connections.recent.${LOCAL_SQLITE}`).focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(browse).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('openAnything.input')).toBeFocused();
  await expect(page.getByTestId('explorer.header.name')).toHaveText('local.sqlite');
  expect(errors).toEqual([]);
});

test('the first run: an engine tile opens the form with that engine', async ({ page }) => {
  await openApp(page, app, { scenario: 'empty' });
  await expect(page.getByTestId('connections.firstRun.title')).toHaveText('Connect your first database');
  const tile = page.getByTestId('connections.firstRun.engine.sqlite');
  await expect(tile).toContainText('SQLite');
  await tile.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('connections.form.body')).toBeVisible();
  await expect(page.getByTestId('connections.form.field.file')).toBeVisible();
});

test('the first run: a pasted URL opens the form filled in, its password asked for, not stored', async ({
  page,
}) => {
  await openApp(page, app, { scenario: 'empty' });
  const url = page.getByTestId('connections.firstRun.url');
  await url.fill('gopher://nowhere');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('connections.firstRun.urlError')).toBeVisible();
  await expect(page.getByTestId('connections.form.body')).toHaveCount(0);

  await url.fill('postgres://bob:s3cret@db.example.com:5433/shop');
  await page.getByTestId('connections.firstRun.continue').click();
  await expect(page.getByTestId('connections.form.body')).toBeVisible();
  await expect(page.getByTestId('connections.form.field.host')).toHaveValue('db.example.com');
  await expect(page.getByTestId('connections.form.field.database')).toHaveValue('shop');
  await expect(page.getByTestId('connections.form.secret.dbPassword.policy')).toHaveValue('ask');
});
