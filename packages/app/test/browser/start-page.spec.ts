import { expect, type Page } from '@playwright/test';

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
