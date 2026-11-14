import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

import { chooseProject, type MockApp, openApp, test } from './_harness';

// WP 13.22b (local sites Phase 3 plan §3.6, PR 19): simple mode, the idle setting and adopting worktrees on the mock.
// With simple mode on, blog shows one sentence and one action, and Start walks the ladder's steps, each with its own
// approval, then starts; Details shows the full view. The active Project's worktree with no site is adopted and shows
// under shop. Keyboard-only, axe, and screenshots in Graphite and Graphite Light to test-results/.

test.describe.configure({ timeout: 180_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

const SHOP_PROJECT = '0191f0a0-0000-7000-8000-00000000b001';
const BLOG = '0191f0a0-0000-7000-8000-00000000e002';
const CONFIRMS = ['sites.runtimes.confirm', 'projects.confirm.run'];

async function openSites(
  page: Page,
  settings: Record<string, unknown> = {},
  scenario = 'sites',
): Promise<void> {
  await openApp(page, app, { scenario, settings: { 'sites.simpleMode': true, ...settings } });
  await page.getByTestId('projects.picker.trigger').click();
  await page.getByTestId(`projects.picker.project.${SHOP_PROJECT}`).click();
  await page.getByTestId('shell.switcher.sites').click();
  await expect(page.getByTestId('sites.sidebar')).toBeVisible();
}

const serious = async (page: Page): Promise<string[]> => {
  const results = await new AxeBuilder({ page }).analyze();
  return results.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
};

test('blog shows one sentence and one action, and Start walks each step with its approval, then starts', async ({
  page,
}) => {
  // No PHP on this computer, and blog has no vendor folder.
  await openSites(page, {}, 'sites-nophp');
  await chooseProject(page, null);
  await page.getByTestId(`sites.sidebar.site.${BLOG}`).click();
  await expect(page.getByTestId('sites.simple')).toBeVisible();
  await expect(page.getByTestId('sites.simple.problem')).toHaveCount(1);
  await expect(page.getByTestId('sites.simple.fix')).toHaveCount(1);
  await expect(page.getByTestId('sites.overview')).toHaveCount(0);

  await page.getByTestId('sites.simple.start').click();
  let approvals = 0;
  for (let round = 0; round < 40 && !(await page.getByTestId('sites.simple.url').isVisible()); round += 1) {
    for (const id of CONFIRMS) {
      const button = page.getByTestId(id);
      if (await button.isVisible()) {
        await button.click();
        approvals += 1;
      }
    }
    await page.waitForTimeout(250);
  }
  await expect(page.getByTestId('sites.simple.url')).toBeVisible();
  // The mock's blog needs PHP only: its install's confirmation is the walk's one approval (a local start asks none).
  expect(approvals).toBeGreaterThanOrEqual(1);

  await page.getByTestId('sites.simple.details').click();
  await expect(page.getByTestId('sites.overview')).toBeVisible();
});

test('the worktree made outside shows under “Worktrees not running here”, and adopting it puts it under shop', async ({
  page,
}) => {
  await openSites(page, { 'sites.simpleMode': false });
  await expect(page.getByTestId('sites.worktrees')).toContainText('hotfix/login');
  await page.getByTestId('sites.worktree.hotfix-login.adopt').click();
  await expect(page.getByTestId('sites.worktrees')).toHaveCount(0);
  await expect(page.getByTestId('sites.sidebar.section.project')).toContainText('hotfix/login');
});

test('works from the keyboard alone', async ({ page }) => {
  await openSites(page);
  await chooseProject(page, null);
  await page.getByTestId(`sites.sidebar.site.${BLOG}`).focus();
  await page.keyboard.press('Enter');
  await page.getByTestId('sites.simple.details').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('sites.overview')).toBeVisible();
  // The worktree is shop's, so it shows with shop open (UI-19).
  await chooseProject(page, SHOP_PROJECT);
  await page.getByTestId('sites.worktree.hotfix-login.adopt').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('sites.worktrees')).toHaveCount(0);
});

for (const [theme, kind] of [
  ['graphite', 'dark'],
  ['graphite-light', 'light'],
] as const) {
  test(`axe and screenshots (${theme})`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: kind, reducedMotion: 'reduce' });
    const pick = kind === 'dark' ? 'appearance.darkTheme' : 'appearance.lightTheme';
    await openSites(page, { 'appearance.theme': kind, [pick]: theme }, 'sites-nophp');
    await chooseProject(page, null);
    await page.getByTestId(`sites.sidebar.site.${BLOG}`).click();
    await expect(page.getByTestId('sites.simple.problem')).toBeVisible();
    expect(await serious(page)).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath(`sites-simple-${theme}.png`) });
  });
}
