import { expect, type Page } from '@playwright/test';

import { openApp, test, type MockApp } from './_harness';
import { paintedHue } from './_harness/paint';

// UI hunt 2026-11-15 on the deploy scenario, in a short 1280×720 window in light: the server page's tabs stay inside
// the panel, a Recent deploys row never draws its badge over its commit, the server overview's no-services line takes
// its whole row, and staging tints the title bar amber, not salmon.

test.describe.configure({ timeout: 120_000 });
test.use({ viewport: { width: 1280, height: 720 } });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

const SHOP = '0191f0a0-0000-7000-8000-00000000b001';
const SHOP_PROD = '0191f0a0-0000-7000-8000-00000000c001';

/** Opens the deploy scenario in light, with shop active at staging, on the deploy applet. */
async function openStaging(page: Page): Promise<void> {
  await openApp(page, app, { scenario: 'deploy', settings: { 'appearance.theme': 'light' } });
  await page.getByTestId('projects.picker.trigger').click();
  await page.getByTestId(`projects.picker.project.${SHOP}`).click();
  await page.getByTestId('projects.environment.trigger').click();
  await page.getByTestId('projects.environment.staging').click();
  await page.getByTestId('shell.switcher.deploy').click();
  await expect(page.getByTestId('deploy.target.staging')).toBeVisible();
}

const overlap = (
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
): boolean => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

test('keeps each Recent deploys row’s badge off its commit, and titles the row', async ({ page }) => {
  await openStaging(page);
  const rows = page.locator('[data-testid^="deploy.activity.row."][data-slot="list-row"]');
  await expect(rows.first()).toBeVisible();
  for (const row of await rows.all()) {
    const id = await row.getAttribute('data-testid');
    const badge = await page.getByTestId(`${id}.state`).boundingBox();
    const chip = await row.locator('[data-slot="list-row-meta"] > *').first().boundingBox();
    if (!badge || !chip) throw new Error(`${id} has no badge or commit`);
    expect(overlap(badge, chip), `${id}: the badge covers the commit`).toBe(false);
    const title = page.getByTestId(`${id}.title`);
    expect(await title.getAttribute('title')).toBe((await title.innerText()).trim());
  }
});

// UI polish 2026-12-24: the server page's tabs are the environment page's segmented strip, one row that scrolls
// sideways inside the panel; each tab scrolls into the strip's view.
test('keeps the server page’s tabs in one scrolling row inside the panel, and gives the no-services line its whole row', async ({
  page,
}) => {
  await openStaging(page);
  await page.getByTestId(`deploy.sidebar.server.${SHOP_PROD}`).click();
  const tabs = page.getByTestId('deploy.server.tabs');
  await expect(tabs).toBeVisible();
  const panel = await tabs.evaluate((list) => list.parentElement?.getBoundingClientRect().right ?? 0);
  const strip = await tabs.boundingBox();
  if (!strip) throw new Error('No tab strip');
  expect(strip.x + strip.width).toBeLessThanOrEqual(panel);
  const tops = new Set<number>();
  for (const tab of await page.locator('[data-testid^="deploy.server.tabs."]').all()) {
    await tab.scrollIntoViewIfNeeded();
    await expect(tab).toBeVisible();
    const box = await tab.boundingBox();
    if (!box) throw new Error(`${await tab.innerText()} has no box`);
    tops.add(Math.round(box.y));
    expect(box.x + box.width, await tab.innerText()).toBeLessThanOrEqual(strip.x + strip.width + 1);
  }
  expect(tops.size, 'the tabs keep to one row').toBe(1);
  const none = page.getByTestId('deploy.server.overview.services.none');
  await expect(none).toBeVisible();
  const grid = await none.evaluate((line) => line.closest('.grid')?.getBoundingClientRect().width ?? 0);
  expect((await none.boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(grid - 1);
});

test('tints the title bar amber on staging in light', async ({ page }) => {
  await openStaging(page);
  const hue = await paintedHue(page.getByTestId('shell.titlebar'));
  expect(hue).toBeGreaterThanOrEqual(33);
  expect(hue).toBeLessThanOrEqual(50);
});

// Hunt 4, finding 13: a long Server name truncates in the sidebar, with the name in its row's title, and every row
// keeps the sidebar's width: the list never scrolls sideways.
test('a long server name truncates in the sidebar, with its name in the title, and no row widens', async ({
  page,
}) => {
  const long = 'eu-west-1 production web and queue workers (primary, autoscaled)';
  const host = 'ec2-18-202-154-231.eu-west-1.compute.amazonaws.com';
  await openApp(page, app, { scenario: 'deploy', settings: { 'appearance.theme': 'light' } });
  await page.getByTestId('shell.switcher.deploy').click();
  await page.getByTestId('deploy.sidebar.addServer').click();
  await page.getByTestId('projects.servers.new').click();
  await page.getByTestId('projects.servers.form.name').fill(long);
  await page.getByTestId('projects.servers.form.host').fill(host);
  await page.getByTestId('projects.servers.form.user').fill('deploy');
  await page.getByTestId('projects.servers.form.save').click();
  await page.getByTestId('shell.switcher.deploy').click();
  const row = page.locator('[data-testid^="deploy.sidebar.server."]').filter({ hasText: 'eu-west-1' });
  await expect(row).toHaveAttribute('title', `${long} · deploy@${host}`);
  expect(await row.locator('span.truncate').evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  const list = page.getByTestId('deploy.sidebar.section.servers');
  const scroller = list.locator('xpath=..');
  expect(await scroller.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  const listBox = await list.boundingBox();
  for (const each of await page.locator('[data-testid^="deploy.sidebar.server."]').all()) {
    const box = await each.boundingBox();
    expect(box!.x + box!.width).toBeLessThanOrEqual(listBox!.x + listBox!.width + 0.5);
  }
});
