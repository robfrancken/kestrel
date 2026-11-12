import { expect, type Page } from '@playwright/test';

import { type MockApp, openApp, runFromPalette, test } from './_harness';

// The database applet's start page (the list of databases since UI-4a, board NebList) in the browser: search,
// collapsing a group, "← Databases" from a connection and from the Add a database page, the first-run tiles and the
// paste-URL flow.

test.describe.configure({ timeout: 180_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

const SHOP = '0191f0a0-0000-7000-8000-00000000a001';
const PROD_EU = '0191f0a0-0000-7000-8000-000000000001';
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
