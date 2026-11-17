import { expect, type Page } from '@playwright/test';

import { openApp, test, type MockApp } from './_harness';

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

test('fits every tab of the server page inside the panel, and gives the no-services line its whole row', async ({
  page,
}) => {
  await openStaging(page);
  await page.getByTestId(`deploy.sidebar.server.${SHOP_PROD}`).click();
  const tabs = page.getByTestId('deploy.server.tabs');
  await expect(tabs).toBeVisible();
  const panel = await tabs.evaluate((list) => list.parentElement?.getBoundingClientRect().right ?? 0);
  for (const tab of await page.locator('[data-testid^="deploy.server.tabs."]').all()) {
    await expect(tab).toBeVisible();
    const box = await tab.boundingBox();
    expect((box?.x ?? 0) + (box?.width ?? 0), await tab.innerText()).toBeLessThanOrEqual(panel);
  }
  const none = page.getByTestId('deploy.server.overview.services.none');
  await expect(none).toBeVisible();
  const grid = await none.evaluate((line) => line.closest('.grid')?.getBoundingClientRect().width ?? 0);
  expect((await none.boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(grid - 1);
});

test('tints the title bar amber on staging in light', async ({ page }) => {
  await openStaging(page);
  // Through a canvas: a color-mix() background may compute to oklab(), which a pixel reads back as RGB.
  const [r, g, b] = await page.getByTestId('shell.titlebar').evaluate((bar) => {
    const context = document.createElement('canvas').getContext('2d');
    if (!context) return [0, 0, 0];
    context.fillStyle = getComputedStyle(bar).backgroundColor;
    context.fillRect(0, 0, 1, 1);
    return [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)];
  });
  const max = Math.max(r!, g!, b!);
  const span = max - Math.min(r!, g!, b!);
  const sector = max === r ? ((g! - b!) / span) % 6 : max === g ? (b! - r!) / span + 2 : (r! - g!) / span + 4;
  const hue = (sector * 60 + 360) % 360;
  expect(hue, `rgb(${r}, ${g}, ${b})`).toBeGreaterThanOrEqual(33);
  expect(hue).toBeLessThanOrEqual(50);
});
