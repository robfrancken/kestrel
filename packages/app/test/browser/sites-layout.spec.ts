import { expect, type Locator, type Page } from '@playwright/test';

import { openApp, test, type MockApp } from './_harness';
import { siteTab } from './_harness/sites';

// UI hunt 2026-11-15 on the sites scenario, at 1440×900 and a short 1280×720 window: every tab of a site starts its
// content where the header does (the tabs other than Overview, and a branch site's branch line, sat 14px wider on both
// sides; the padding is the same on both, so the left edge says it), and a sidebar row fills the sidebar (an invisible
// start/stop button used to hold 25px of it).

test.describe.configure({ timeout: 120_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

const SHOP_PROJECT = '0191f0a0-0000-7000-8000-00000000b001';
const SITES = {
  shop: '0191f0a0-0000-7000-8000-00000000e001',
  featureX: '0191f0a0-0000-7000-8000-00000000e004',
};

async function openShop(page: Page): Promise<void> {
  await openApp(page, app, { scenario: 'sites' });
  await page.getByTestId('projects.picker.trigger').click();
  await page.getByTestId(`projects.picker.project.${SHOP_PROJECT}`).click();
  await page.getByTestId('shell.switcher.sites').click();
  await expect(page.getByTestId('sites.header')).toBeVisible();
}

/** Where a region's visible content starts: its leftmost text or control. */
function contentLeft(region: Locator): Promise<number> {
  return region.evaluate((root) =>
    Math.min(
      ...[...root.querySelectorAll<HTMLElement>('button, input, select, textarea, label, p, h2, h3, span')]
        .map((element) => element.getBoundingClientRect())
        .filter((rect) => rect.width > 2 && rect.height > 2)
        .map((rect) => rect.left),
    ),
  );
}

async function headerLeft(page: Page): Promise<number> {
  const box = await page.getByTestId('sites.header').boundingBox();
  if (!box) throw new Error('No site header');
  return box.x;
}

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 1280, height: 720 },
])
  test.describe(`at ${viewport.width}×${viewport.height}`, () => {
    test.use({ viewport });

    test('starts every tab’s content where the header starts', async ({ page }) => {
      await openShop(page);
      const header = await headerLeft(page);
      for (const [tab, region] of [
        ['overview', 'sites.overview'],
        ['logs', 'sites.logs'],
        ['requests', 'sites.requests'],
        ['services', 'sites.services'],
        ['recipe', 'sites.recipe'],
        ['settings', 'sites.settings'],
      ] as const) {
        await siteTab(page, tab);
        const left = await contentLeft(page.getByTestId(region));
        expect(Math.abs(left - header), `${tab} starts at the header`).toBeLessThanOrEqual(1);
      }
    });

    test('starts a branch site’s branch line and snapshots where the header starts', async ({ page }) => {
      await openShop(page);
      await page.getByTestId(`sites.sidebar.site.${SITES.featureX}`).click();
      await expect(page.getByTestId('sites.branch.line')).toBeVisible();
      const header = await headerLeft(page);
      expect(
        Math.abs((await contentLeft(page.getByTestId('sites.branch.line'))) - header),
      ).toBeLessThanOrEqual(1);
      await siteTab(page, 'snapshots');
      expect(Math.abs((await contentLeft(page.getByTestId('sites.snapshots'))) - header)).toBeLessThanOrEqual(
        1,
      );
    });

    test('fills the sidebar with each row, as far from its right edge as from its left', async ({ page }) => {
      await openShop(page);
      await page.mouse.move(viewport.width - 10, viewport.height - 10);
      const sidebar = await page.getByTestId('sites.sidebar').boundingBox();
      const row = await page.getByTestId(`sites.sidebar.site.${SITES.shop}`).boundingBox();
      if (!sidebar || !row) throw new Error('No sidebar row');
      const leftGap = row.x - sidebar.x;
      const rightGap = sidebar.x + sidebar.width - (row.x + row.width);
      expect(Math.abs(rightGap - leftGap)).toBeLessThanOrEqual(2);
      // The start/stop button still shows on hover, over the row's end, in place of the dot.
      await page.getByTestId(`sites.sidebar.site.${SITES.shop}`).hover();
      await expect(page.getByTestId(`sites.sidebar.toggle.${SITES.shop}`)).toHaveCSS('opacity', '1');
      const toggle = await page.getByTestId(`sites.sidebar.toggle.${SITES.shop}`).boundingBox();
      if (!toggle) throw new Error('No start/stop button');
      expect(toggle.x + toggle.width).toBeLessThanOrEqual(row.x + row.width);
    });
  });

// UI hunt 3: the Requests tab's count chip, a neutral badge on the segmented track, reads 4.5:1 in the themes where its
// second-step text fell short (#15); and a tab panel, a Tab stop, shows its focus ring (#9).
const API = '0191f0a0-0000-7000-8000-00000000e003';

async function openApi(page: Page, settings: Record<string, string> = {}): Promise<void> {
  await openApp(page, app, { scenario: 'sites', settings });
  await page.getByTestId('shell.switcher.sites').click();
  await page.getByTestId(`sites.sidebar.site.${API}`).click();
  await expect(page.getByTestId('sites.tabs.requests.count')).toBeVisible();
}

/** The contrast of an element's text on every surface under it, composited as the page paints them. */
function paintedContrast(locator: Locator): Promise<number> {
  return locator.evaluate((element) => {
    const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('no 2D canvas');
    const paint = (color: string): [number, number, number] => {
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      const [r = 0, g = 0, b = 0] = context.getImageData(0, 0, 1, 1).data;
      return [r, g, b];
    };
    const layers: string[] = [];
    for (let node: Element | null = element; node; node = node.parentElement)
      layers.unshift(getComputedStyle(node).backgroundColor);
    let background: [number, number, number] = [0, 0, 0];
    for (const layer of layers) background = paint(layer);
    const text = paint(getComputedStyle(element).color);
    const luminance = (rgb: [number, number, number]): number => {
      const [r, g, b] = rgb.map((channel) => {
        const c = channel / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      }) as [number, number, number];
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const [hi, lo] = [luminance(text), luminance(background)].sort((x, y) => y - x) as [number, number];
    return (hi + 0.05) / (lo + 0.05);
  });
}

for (const theme of ['nord', 'solarized-dark'] as const) {
  test(`the Requests count reads 4.5:1 on the track and on the chosen tab (${theme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await openApi(page, { 'appearance.theme': 'dark', 'appearance.darkTheme': theme });
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    const count = page.getByTestId('sites.tabs.requests.count');
    expect(await paintedContrast(count)).toBeGreaterThanOrEqual(4.5);
    await siteTab(page, 'requests');
    expect(await paintedContrast(count)).toBeGreaterThanOrEqual(4.5);
  });
}

test('a tab panel shows its focus ring when Tab reaches it', async ({ page }) => {
  await openApi(page);
  await page.getByTestId('sites.tabs.overview').focus();
  await page.keyboard.press('Tab');
  const panel = page.locator('[role="tabpanel"][data-state="active"]');
  await expect(panel).toBeFocused();
  expect(await panel.evaluate((element) => getComputedStyle(element).boxShadow)).toMatch(/inset/);
});
