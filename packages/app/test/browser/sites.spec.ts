import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

import { chooseProject, type MockApp, openApp, openPalette, test } from './_harness';
import {
  openSiteDetails,
  openSiteMenu,
  showBranchPlan,
  showProcessDetails,
  showSiteChecks,
  siteTab,
} from './_harness/sites';

// WP 13.5 (local sites design §12, "Browser"): the sites applet on the mock's `sites` scenario. The empty states; Add
// site from the active Project and from a chosen folder; Start → running → URL; the Logs tab following and pausing on
// scroll; a crashing site's last lines and Restart; the Settings tab's PHP picker with Lerd's wrapper disabled; a
// keyboard-only walk; axe; and screenshots in Graphite and Graphite Light to test-results/ for the pull request.
// WP 13.12d (§10.5, §4.6): Home's Sites section, the palette verbs, and the site view's hand-offs.

test.describe.configure({ timeout: 120_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

const PROJECTS = {
  shop: '0191f0a0-0000-7000-8000-00000000b001',
  broken: '0191f0a0-0000-7000-8000-00000000b002',
};
const SHOP_PROJECT_ID = '0191f0a0-0000-7000-8000-00000000b001';
const SITES = {
  shop: '0191f0a0-0000-7000-8000-00000000e001',
  blog: '0191f0a0-0000-7000-8000-00000000e002',
  api: '0191f0a0-0000-7000-8000-00000000e003',
  featureX: '0191f0a0-0000-7000-8000-00000000e004',
};

/** Opens the app on a scenario, makes a Project active when asked, and shows the sites applet. */
async function openSites(
  page: Page,
  options: { scenario?: string; project?: string; settings?: Record<string, unknown> } = {},
): Promise<void> {
  await openApp(page, app, { scenario: options.scenario ?? 'sites', settings: options.settings ?? {} });
  if (options.project) {
    await page.getByTestId('projects.picker.trigger').click();
    const item = page.getByTestId(`projects.picker.project.${options.project}`);
    // The item's name, not the badge beside it (a broken project file says so).
    const name = (await item.locator('[translate="no"]').innerText()).trim();
    await item.click();
    // The environment switcher shows only when there is a choice (not for broken), so the Project's name says the pick took.
    await expect(page.getByTestId('projects.switcher.name')).toHaveText(name);
  }
  await page.getByTestId('shell.switcher.sites').click();
  await expect(page.getByTestId('sites.sidebar')).toBeVisible();
}

/** Shows a site from the sidebar, in its Project (UI-19): shop and feature-x are shop's, api and blog in none. */
async function showSite(page: Page, siteId: string, name: string): Promise<void> {
  await chooseProject(page, siteId === SITES.shop || siteId === SITES.featureX ? SHOP_PROJECT_ID : null);
  await page.getByTestId('shell.switcher.sites').click();
  await page.getByTestId(`sites.sidebar.site.${siteId}`).click();
  await expect(page.getByTestId('sites.header.name')).toHaveText(name);
}

// Without motion: the api fixture's crash notification can be fading in or out while axe reads the page, and a
// half-faded toast fails colour contrast for no real reason.
const serious = async (page: Page): Promise<string[]> => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const results = await new AxeBuilder({ page }).analyze();
  return results.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
};

test('the empty states say what belongs here, with one action and its keycap', async ({ page }) => {
  await openSites(page, { scenario: 'projects' });
  await expect(page.getByTestId('sites.empty.none')).toContainText('No sites yet');
  await expect(page.getByTestId('sites.empty.add')).toBeVisible();
  await expect(page.getByTestId('shared.shortcut.sites.add')).toBeVisible();
  // Hunt 7: Add a site's empty folder field says so in the interface's font; a chosen path is monospace.
  await page.getByTestId('sites.empty.add').click();
  const folder = page.getByTestId('sites.add.folder');
  const fonts = await folder.evaluate((el) => ({
    placeholder: getComputedStyle(el, '::placeholder').fontFamily,
    value: getComputedStyle(el).fontFamily,
    body: getComputedStyle(document.body).fontFamily,
  }));
  expect(fonts.placeholder).toBe(fonts.body);
  expect(fonts.value).not.toBe(fonts.body);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('sites.add.dialog')).toBeHidden();
  await page.getByTestId('projects.picker.trigger').click();
  await page.getByTestId(`projects.picker.project.${PROJECTS.broken}`).click();
  await expect(page.getByTestId('sites.empty.project')).toContainText('broken has no site yet.');
  await expect(page.getByTestId('sites.empty.addProject')).toHaveText('Add broken as a site');
  expect(await serious(page)).toEqual([]);
});

// The hunt of 2026-11-18, finding 4: at the smallest window the site's tabs scroll sideways inside its page instead
// of running past its edge, so Settings stays whole and can be reached.
test('at the smallest window the site’s tabs scroll inside its page, and the last one can be reached', async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 500 });
  await openSites(page);
  await showSite(page, SITES.shop, 'shop');
  const site = await page.getByTestId(`sites.site.${SITES.shop}`).boundingBox();
  const list = page.getByTestId('sites.tabs.overview').locator('xpath=..');
  const tabs = await list.boundingBox();
  expect(site!.x + site!.width).toBeLessThanOrEqual(800);
  expect(tabs!.x + tabs!.width).toBeLessThanOrEqual(site!.x + site!.width);
  expect(await list.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  // Hunt 4, finding 10: the tabs start at the list's start, so the first one, Overview, is whole and reachable.
  const first = await page.getByTestId('sites.tabs.overview').boundingBox();
  expect(first!.x).toBeGreaterThanOrEqual(tabs!.x);
  expect(await list.evaluate((el) => el.scrollLeft)).toBe(0);
  await page.getByTestId('sites.tabs.settings').click();
  await expect(page.getByTestId('sites.tabs.settings')).toHaveAttribute('data-state', 'active');
});

// Hunt 4, finding 9: at the smallest window a long name truncates, with the whole name as its title, and the page's
// main button and its ··· menu stay in the window.
test('at the smallest window a long site name truncates, and Start site and ··· stay in reach', async ({
  page,
}) => {
  const long = 'Customer analytics warehouse EU reporting dashboard (legacy)';
  await page.setViewportSize({ width: 800, height: 500 });
  await openSites(page);
  await page.getByTestId('sites.sidebar.add').click();
  await page.getByTestId('sites.add.chooseFolder').click();
  await page.getByTestId('shell.dialog.input').fill('/Users/dev/Code/site');
  await page.getByTestId('shell.dialog.confirm').click();
  await expect(page.getByTestId('sites.add.kind')).toContainText('Node');
  await page.getByTestId('sites.add.name').fill(long);
  await page.getByTestId('sites.add.submit').click();
  const name = page.getByTestId('sites.header.name');
  await expect(name).toHaveAttribute('title', long);
  expect(await name.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  for (const id of ['sites.header.start', 'sites.header.more']) {
    const box = await page.getByTestId(id).boundingBox();
    expect(box!.x + box!.width, id).toBeLessThanOrEqual(800);
  }
});

test('adds the active Project as a site, which says when it can’t tell how to serve it', async ({ page }) => {
  await openSites(page, { project: PROJECTS.broken });
  await page.getByTestId('sites.empty.addProject').click();
  await expect(page.getByTestId('sites.add.folder')).toHaveValue('/Users/dev/Code/broken');
  await expect(page.getByTestId('sites.add.kind')).toContainText('Unknown');
  await expect(page.getByTestId('sites.add.noProcesses')).toBeVisible();
  await expect(page.getByTestId('sites.add.name')).toHaveValue('broken');
  expect(await serious(page)).toEqual([]);
  await page.getByTestId('sites.add.submit').click();
  await expect(page.getByTestId('sites.add.dialog')).toBeHidden();
  await expect(page.getByTestId('sites.header.name')).toHaveText('broken');
  await expect(page.getByTestId('sites.empty.unknown')).toBeVisible();
  await expect(
    page.getByTestId('sites.sidebar.section.project').locator('[data-testid^="sites.sidebar.site."]'),
  ).toHaveCount(1);
});

test('adds a chosen Node folder and starts it: running, with its URL', async ({ page }) => {
  await openSites(page);
  await page.getByTestId('sites.sidebar.add').click();
  // In a browser, Choose folder… asks for a typed path (mock mode has no folders to show).
  await page.getByTestId('sites.add.chooseFolder').click();
  await page.getByTestId('shell.dialog.input').fill('/Users/dev/Code/site');
  await page.getByTestId('shell.dialog.confirm').click();
  await expect(page.getByTestId('sites.add.kind')).toContainText('Node');
  await expect(page.getByTestId('sites.add.process.dev')).toHaveAttribute('data-state', 'checked');
  await page.getByTestId('sites.add.submitAndStart').click();
  await expect(page.getByTestId('sites.header.name')).toHaveText('site');
  await expect(page.getByTestId('sites.header.state')).toHaveText('Running');
  await expect(page.getByTestId('sites.header.url')).toHaveText(/^http:\/\/[a-z0-9-]+\.localhost:8180$/);
  await expect(page.getByTestId('sites.header.open')).toBeVisible();
});

test('starts a stopped site: starting, running, then its URL and Open in browser; Stop stops it', async ({
  page,
}) => {
  await openSites(page);
  await showSite(page, SITES.blog, 'blog');
  await expect(page.getByTestId('sites.header.state')).toHaveText('Stopped');
  await expect(page.getByTestId('sites.header.url')).toHaveCount(0);
  await page.getByTestId('sites.header.start').click();
  await expect(page.getByTestId('sites.header.state')).toHaveText('Running');
  await expect(page.getByTestId('sites.header.url')).toHaveText(/^http:\/\/[a-z0-9-]+\.localhost:8180$/);
  await showProcessDetails(page, 'web');
  await expect(page.getByTestId('sites.process.web.port')).toHaveText(/^:\d+$/);
  await expect(page.getByTestId('sites.header.open')).toBeVisible();
  await expect(page.getByTestId('sites.header.start')).toHaveCount(0);
  await page.getByTestId('sites.header.stop').click();
  await expect(page.getByTestId('sites.header.state')).toHaveText('Stopped');
});

test('the Logs tab follows the web process, pauses when scrolled up and follows again', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 420 });
  await openSites(page, { project: PROJECTS.shop });
  await expect(page.getByTestId('sites.header.state')).toHaveText('Running');
  await siteTab(page, 'logs');
  const view = page.getByTestId('sites.logs.view');
  const follow = page.getByTestId('sites.logs.follow');
  await expect(view).toContainText('GET /');
  // v2 (board OutLogs): the toggle is Pause, pressed while paused.
  await expect(follow).toHaveAttribute('aria-pressed', 'false');
  // A request line every 500 ms: wait until the view scrolls.
  await expect
    .poll(() => view.evaluate((el) => el.scrollHeight > el.clientHeight + 60), { timeout: 60_000 })
    .toBe(true);
  const atEnd = () => view.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight <= 4);
  await expect.poll(atEnd).toBe(true);
  await view.hover();
  await page.mouse.wheel(0, -400);
  await expect(follow).toHaveAttribute('aria-pressed', 'true');
  const top = await view.evaluate((el) => el.scrollTop);
  await page.waitForTimeout(1200);
  expect(await view.evaluate((el) => el.scrollTop)).toBe(top);
  await follow.click();
  await expect(follow).toHaveAttribute('aria-pressed', 'false');
  await expect.poll(atEnd).toBe(true);
  // Another process has its own log.
  await page.getByTestId('sites.logs.process.vite').click();
  await expect(view).toContainText('— started');
});

// Hunt 7: a running process's card has no empty strip under its command: Details, Restart and Stop show over its
// corner on hover, as they do while it's focused.
test('a running process card ends under its command, and shows its actions on hover', async ({ page }) => {
  await openSites(page, { project: PROJECTS.shop });
  await expect(page.getByTestId('sites.process.web.state')).toHaveText('Running');
  const card = page.getByTestId('sites.process.web');
  const gap = await card.evaluate((el) => {
    const box = el.querySelector('[data-slot="card"]')!.getBoundingClientRect();
    const summary = el.querySelector('[data-testid="sites.process.web.summary"]')!.getBoundingClientRect();
    return box.bottom - summary.bottom;
  });
  expect(gap).toBeLessThanOrEqual(16);
  // Opacity isn't inherited: what shows is the product of the element's and its ancestors'.
  const shown = (testId: string) =>
    page.getByTestId(testId).evaluate((el) => {
      let opacity = 1;
      for (let node: Element | null = el; node; node = node.parentElement)
        opacity *= Number(getComputedStyle(node).opacity);
      return opacity;
    });
  expect(await shown('sites.process.web.restart')).toBe(0);
  await card.hover();
  await expect.poll(() => shown('sites.process.web.restart')).toBe(1);
  expect(await shown('sites.process.web.details.toggle')).toBe(1);
  await page.getByTestId('sites.process.web.details.toggle').click();
  await expect(page.getByTestId('sites.process.web.details')).toContainText('artisan');
  expect(await serious(page)).toEqual([]);
});

// Hunt 7: Wrap lines wraps a long line inside the panel instead of clipping it at the edge.
test('Wrap lines wraps long log lines inside the panel', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 600 });
  await openSites(page, { project: PROJECTS.shop });
  await siteTab(page, 'logs');
  const view = page.getByTestId('sites.logs.view');
  await expect(view).toContainText('GET /');
  const sideways = () => view.evaluate((el) => el.scrollWidth > el.clientWidth + 1);
  const tallest = () =>
    view.evaluate((el) =>
      Math.max(...[...el.querySelectorAll<HTMLElement>('[data-log-line]')].map((row) => row.offsetHeight)),
    );
  await expect.poll(sideways).toBe(true);
  expect(await tallest()).toBe(18);
  const wrap = page.getByTestId('sites.logs.wrap');
  await wrap.click();
  await expect(wrap).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(sideways).toBe(false);
  await expect.poll(tallest).toBeGreaterThan(18);
  // The rows don't overlap: each starts below the one before.
  const overlaps = await view.evaluate((el) => {
    const rows = [...el.querySelectorAll<HTMLElement>('[data-log-line]')]
      .map((row) => row.getBoundingClientRect())
      .sort((a, b) => a.top - b.top);
    return rows.some((row, n) => n > 0 && row.top < rows[n - 1]!.bottom - 1);
  });
  expect(overlaps).toBe(false);
});

test('a crash-looping site shows its last lines, and Restart says to install its packages first', async ({
  page,
}) => {
  await openSites(page);
  await showSite(page, SITES.api, 'api');
  await expect(page.getByTestId('sites.process.web.state')).toHaveText('Crashed');
  await expect(page.getByTestId('sites.process.web.problem')).toContainText('Keeps crashing');
  // UI-12 item 7: the last lines wait under the row's Details.
  await showProcessDetails(page, 'web');
  await expect(page.getByTestId('sites.process.web.lastLines')).toContainText('PHP Fatal error');
  await expect(page.getByTestId('sites.notice')).toContainText('vendor/ is missing');
  expect(await serious(page)).toEqual([]);
  // Restart can't work until Composer's install has run (2026-11-18): it says why, under the notice's Install.
  const restart = page.getByTestId('sites.process.web.restart');
  await expect(restart).toHaveAttribute('aria-disabled', 'true');
  await expect(restart).toHaveAccessibleDescription('No Composer packages yet: install them first.');
  await expect(page.getByTestId('sites.health.vendor.action')).toBeVisible();
});

test('the Settings tab lists the detected PHPs, with Lerd’s wrapper disabled', async ({ page }) => {
  await openSites(page, { project: PROJECTS.shop });
  await siteTab(page, 'settings');
  const php = page.getByTestId('sites.settings.php');
  // Automatic, the managed PHP 8.4 the runtimes panel installed (sites Phase 3 plan §3.1.3), listed first, and the
  // host's three. Automatic picks the managed one: it ties with Homebrew's 8.4 (hunt 7).
  await expect(php.locator('option')).toHaveCount(5);
  await expect(php.locator('option').first()).toHaveText('Automatic (PHP 8.4.23)');
  await expect(php.locator('option').nth(1)).toHaveAttribute('value', '/mock/runtimes/php/8.4.23/bin/php');
  const lerd = php.locator('option', { hasText: 'lerd' });
  await expect(lerd).toBeDisabled();
  await expect(lerd).toContainText('can’t serve here');
  await php.selectOption('/opt/local/bin/php83');
  // The site page's footer names the PHP it runs.
  await siteTab(page, 'overview');
  await expect(page.getByTestId('sites.header.php')).toContainText('8.3.12 (MacPorts)');
  await siteTab(page, 'settings');
  await expect(page.getByTestId('sites.settings.process.queue.enabled')).toHaveAttribute(
    'data-state',
    'checked',
  );
  await page.getByTestId('sites.settings.process.web.port').fill('9100');
  await page.getByTestId('sites.settings.process.web.port').press('Tab');
  await expect(page.getByTestId('sites.settings.process.web.port')).toHaveValue('9100');
  expect(await serious(page)).toEqual([]);
});

test('works from the keyboard alone', async ({ page }) => {
  await openSites(page);
  const mac = await page.evaluate(() => /Mac/.test(navigator.userAgent));
  const mod = mac ? 'Meta' : 'Control';
  // ⌥⌘3 shows the applet from anywhere; here it already shows. Pick blog with the keyboard.
  await page.getByTestId(`sites.sidebar.site.${SITES.blog}`).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('sites.header.name')).toHaveText('blog');
  await page.keyboard.press(`${mod}+Enter`);
  await expect(page.getByTestId('sites.header.state')).toHaveText('Running');
  await page.keyboard.press(`${mod}+Shift+L`);
  await expect(page.getByTestId('sites.tabs.logs')).toHaveAttribute('data-state', 'active');
  await expect(page.getByTestId('sites.logs.view')).toContainText('— started');
  await page.keyboard.press(`${mod}+Enter`);
  await expect(page.getByTestId('sites.header.state')).toHaveText('Stopped');
  await page.keyboard.press(`${mod}+N`);
  await expect(page.getByTestId('sites.add.dialog')).toBeVisible();
  await expect(page.getByTestId('sites.add.chooseFolder')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('sites.add.dialog')).toBeHidden();
  // The tabs are a tablist: arrows move between them.
  await openSiteDetails(page);
  await page.getByTestId('sites.tabs.logs').focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('sites.tabs.requests')).toHaveAttribute('data-state', 'active');
});

test("Home's sites row says where the Project's site runs, and opens the applet", async ({ page }) => {
  await openApp(page, app, { scenario: 'sites', home: true });
  await page.getByTestId('projects.picker.trigger').click();
  await page.getByTestId(`projects.picker.project.${PROJECTS.shop}`).click();
  const state = page.getByTestId('home.tool.sites.state');
  await expect(state).toHaveText('Running at shop.localhost:8180');
  await expect(state).toHaveAttribute('data-tone', 'success');
  // api, which stops unexpectedly, isn't shop's: no notice.
  await expect(page.getByTestId('home.notice')).toHaveCount(0);
  expect(await serious(page)).toEqual([]);
  await page.getByTestId('home.tool.sites').click();
  await expect(page.getByTestId('shell.home')).toHaveCount(0);
  await expect(page.getByTestId('shell.switcher.sites')).toHaveAttribute('aria-current', 'page');
});

test('"run branch <name>" in the palette opens Run branch pre-filled and runs nothing', async ({ page }) => {
  await openSites(page, { project: PROJECTS.shop });
  await openPalette(page);
  await page.getByTestId('shell.palette.input').fill('run branch origin/feature-y');
  await expect(page.getByTestId('shell.palette.verb.sites.runBranchNamed')).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('sites.branch.dialog')).toBeVisible();
  await expect(page.getByTestId('sites.branch.branch')).toHaveValue('feature-y');
  await expect(page.getByTestId('sites.branch.opensAt')).toBeVisible({ timeout: 15_000 });
  await showBranchPlan(page);
  await expect(page.getByTestId('sites.branch.plan.step.worktree')).toBeVisible();
  await expect(page.getByTestId('sites.branch.progress.fetch')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('sites.branch.dialog')).toBeHidden();

  // A name that is no branch: the dialog opens with it and says why.
  await openPalette(page);
  await page.getByTestId('shell.palette.input').fill('run branch bad..name');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('sites.branch.branch')).toHaveValue('bad..name');
  await expect(page.getByTestId('sites.branch.hint')).toContainText('Not a branch name');
});

test('"start site" and "open site" act on the environment’s site', async ({ page }) => {
  await openSites(page, { project: PROJECTS.shop });
  await page.getByTestId('sites.header.stop').click();
  await expect(page.getByTestId('sites.header.state')).toHaveText('Stopped');
  // Leave the applet: the verb comes back to it.
  await page.getByTestId('shell.switcher.database').click();
  await openPalette(page);
  await page.getByTestId('shell.palette.input').fill('start site');
  await expect(page.getByTestId('shell.palette.verb.sites.startSite')).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('sites.header.name')).toHaveText('shop');
  await expect(page.getByTestId('sites.header.state')).toHaveText('Running');
  await openPalette(page);
  await page.getByTestId('shell.palette.input').fill('open site');
  await expect(page.getByTestId('shell.palette.verb.sites.openSiteUrl')).toBeVisible();
});

test('the site view hands off: Open database and Tinker here for a Project’s PHP site, branch runs on the timeline', async ({
  page,
}) => {
  await openSites(page, { project: PROJECTS.shop });
  // UI-6: Open database sits in "What it uses"; Tinker in the header's ··· menu.
  await expect(page.getByTestId('sites.header.openDatabase')).toBeVisible();
  await openSiteMenu(page);
  await expect(page.getByTestId('sites.header.tinker')).toBeVisible();
  await page.keyboard.press('Escape');
  await showSite(page, SITES.blog, 'blog');
  await expect(page.getByTestId('sites.header.openDatabase')).toHaveCount(0);
  await openSiteMenu(page);
  await expect(page.getByTestId('sites.header.tinker')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await showSite(page, SITES.featureX, 'feature-x');
  await openSiteMenu(page);
  await expect(page.getByTestId('sites.header.tinker')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByTestId('sites.branch.line.timeline').click();
  await expect(page.getByTestId('projects.timeline')).toBeVisible();
});

for (const [theme, kind] of [
  ['graphite', 'dark'],
  ['graphite-light', 'light'],
] as const) {
  test(`screenshots (${theme})`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: kind, reducedMotion: 'reduce' });
    const pick = kind === 'dark' ? 'appearance.darkTheme' : 'appearance.lightTheme';
    await openSites(page, { project: PROJECTS.shop, settings: { 'appearance.theme': kind, [pick]: theme } });
    await expect(page.getByTestId('sites.header.state')).toHaveText('Running');
    await showSiteChecks(page);
    await expect(page.getByTestId('sites.health.php')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`sites-overview-${theme}.png`) });
    await siteTab(page, 'logs');
    await expect(page.getByTestId('sites.logs.view')).toContainText('GET /');
    await page.screenshot({ path: testInfo.outputPath(`sites-logs-${theme}.png`) });
    await siteTab(page, 'settings');
    await expect(page.getByTestId('sites.settings.php')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`sites-settings-${theme}.png`) });
    await showSite(page, SITES.api, 'api');
    await siteTab(page, 'overview');
    await showProcessDetails(page, 'web');
    await expect(page.getByTestId('sites.process.web.lastLines')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`sites-crashed-${theme}.png`) });
    await page.getByTestId('sites.sidebar.add').click();
    await page.getByTestId('sites.add.chooseFolder').click();
    await page.getByTestId('shell.dialog.input').fill('/Users/dev/Code/shop');
    await page.getByTestId('shell.dialog.confirm').click();
    await expect(page.getByTestId('sites.add.process.web')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`sites-add-${theme}.png`) });
    await page.keyboard.press('Escape');
  });
}

// The keyboard hunt of 2026-11-18, finding 10: Share…, Compare… and Run a branch… open from the ··· menu, whose item is
// gone when the dialog closes, so focus goes back to the ···.
test("the site's ··· dialogs give focus back to the ··· when they close", async ({ page }) => {
  await openSites(page, { project: SHOP_PROJECT_ID });
  await page.getByTestId(`sites.sidebar.site.${SITES.shop}`).click();
  await expect(page.getByTestId('sites.header.name')).toHaveText('shop');
  const more = page.getByTestId('sites.header.more');
  for (const [item, dialog] of [
    ['share', 'sites.share.dialog'],
    ['compare', 'sites.parity.view'],
    ['runBranch', 'sites.branch.dialog'],
  ] as const) {
    await more.focus();
    await page.keyboard.press('Enter');
    await page.getByTestId(`sites.header.${item}`).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId(dialog)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId(dialog)).toHaveCount(0);
    await expect(more).toBeFocused();
  }
});
