import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

import { openApp, test, type MockApp } from './_harness';
import { openSiteDetails, showProcessDetails, siteTab } from './_harness/sites';

// WP 13.12b (local sites design §4.3, §10.1, §11.1, SITES-11): the sites applet's Recipe tab and personal processes on
// the mock's `sites` scenario. shop's project file has a recipe with a manual horizon that main's box hasn't approved
// yet; a folder opened as a new Project has no project file, so the tab starts from the suggestion and Save to
// repository writes the file first; blog has no Project, so its own processes live in Settings. Keyboard-only, axe,
// and screenshots in Graphite and Graphite Light to test-results/ for the pull request.

test.describe.configure({ timeout: 120_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

const PROJECTS = {
  shop: '0191f0a0-0000-7000-8000-00000000b001',
  broken: '0191f0a0-0000-7000-8000-00000000b002',
};
const SITES = { blog: '0191f0a0-0000-7000-8000-00000000e002' };

async function openSites(
  page: Page,
  options: { project?: string; settings?: Record<string, unknown> } = {},
): Promise<void> {
  await openApp(page, app, { scenario: 'sites', settings: options.settings ?? {} });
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

/** Opens a folder as a new Project (it has no project file), makes it active and adds it as a site. */
async function newProjectSite(page: Page, rootPath: string, name: string): Promise<void> {
  await openSites(page);
  await page.getByTestId('projects.picker.trigger').click();
  await page.getByTestId('projects.picker.openFolder').click();
  await page.getByTestId('shell.dialog.input').fill(rootPath);
  await page.getByTestId('shell.dialog.confirm').click();
  await page.getByTestId('projects.openFolder.create').click();
  await expect(page.getByTestId('projects.picker.trigger')).toContainText(name);
  await page.getByTestId('sites.empty.addProject').click();
  await page.getByTestId('sites.add.submit').click();
  await expect(page.getByTestId('sites.header.name')).toHaveText(name);
}

const serious = async (page: Page): Promise<string[]> => {
  const results = await new AxeBuilder({ page }).analyze();
  return results.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
};

// The Save toast, among others (api's crash loop says so in a toast of its own).
const savedToast = (page: Page) => page.locator('[data-sonner-toast]', { hasText: 'Saved to' });

test('shop’s recipe: the file’s processes, and the approval the next start needs', async ({ page }) => {
  await openSites(page, { project: PROJECTS.shop });
  await siteTab(page, 'recipe');
  // Read from the file: the blue strip says so, and no second line repeats it (UI polish 2026-12-24).
  await expect(page.getByTestId('sites.recipe.intro')).toContainText('Saved in the project file');
  await expect(page.getByTestId('sites.recipe.state')).toHaveCount(0);
  await expect(page.getByTestId('sites.recipe.approval')).toContainText('asks before it runs');
  await expect(page.getByTestId('sites.recipe.approval')).toContainText('horizon: {php} artisan horizon');
  await expect(page.getByTestId('sites.recipe.process.horizon.run')).toHaveValue('{php} artisan horizon');
  await expect(page.getByTestId('sites.recipe.process.horizon.start')).toHaveAttribute(
    'data-state',
    'unchecked',
  );
  await expect(page.getByTestId('sites.recipe.services.compose')).toHaveValue('compose.yaml');
  await expect(page.getByTestId('sites.recipe.services.start')).toHaveValue('mysql redis mailpit');
  await expect(page.getByTestId('sites.recipe.branch.setup')).toHaveValue('{php} artisan storage:link');
  // The Overview says where a process comes from.
  await siteTab(page, 'overview');
  await expect(page.getByTestId('sites.process.horizon.origin')).toHaveText('Recipe');
  await expect(page.getByTestId('sites.process.web.origin')).toHaveCount(0);
  await siteTab(page, 'recipe');
  expect(await serious(page)).toEqual([]);
});

test('Write project file writes the edited recipe; the toast names the file and the box asks again', async ({
  page,
}) => {
  await openSites(page, { project: PROJECTS.shop });
  await siteTab(page, 'recipe');
  const run = page.getByTestId('sites.recipe.process.horizon.run');
  await run.fill('{php} artisan horizon "--environment=local');
  await expect(page.getByTestId('sites.recipe.process.horizon.run.error')).toBeVisible();
  await expect(page.getByTestId('sites.recipe.save')).toBeDisabled();
  await run.fill('{php} artisan horizon --environment=local');
  await page.getByTestId('sites.recipe.php').fill('^8.4');
  await page.getByTestId('sites.recipe.save').click();
  await expect(savedToast(page)).toContainText('Saved to');
  await expect(savedToast(page)).toContainText('project.json');
  await expect(page.getByTestId('sites.recipe.approval')).toContainText(
    'horizon: {php} artisan horizon --environment=local',
  );
  await expect(page.getByTestId('sites.recipe.php')).toHaveValue('^8.4');
});

test('adds and removes recipe processes: a new one is saved, a detected one is turned off', async ({
  page,
}) => {
  await openSites(page, { project: PROJECTS.shop });
  await siteTab(page, 'recipe');
  await page.getByTestId('sites.recipe.addProcess').click();
  await page.getByTestId('sites.recipe.newProcess.key').fill('app');
  await page.getByTestId('sites.recipe.newProcess.run').fill('{php} artisan reverb:start');
  await page.getByTestId('sites.recipe.newProcess.add').click();
  await expect(page.getByTestId('sites.recipe.newProcess.key.error')).toBeVisible();
  await page.getByTestId('sites.recipe.newProcess.key').fill('reverb');
  await page.getByTestId('sites.recipe.newProcess.add').click();
  await expect(page.getByTestId('sites.recipe.process.reverb.run')).toHaveValue('{php} artisan reverb:start');
  // horizon is only the file's: Remove deletes it. queue is detected: Remove turns it off (null), with Restore.
  await page.getByTestId('sites.recipe.process.horizon.remove').click();
  await expect(page.getByTestId('sites.recipe.process.horizon.run')).toHaveCount(0);
  await page.getByTestId('sites.recipe.addProcess').click();
  await page.getByTestId('sites.recipe.newProcess.cancel').click();
  await expect(page.getByTestId('sites.recipe.newProcess.key')).toHaveCount(0);
  await page.getByTestId('sites.recipe.process.queue.remove').click();
  await expect(page.getByTestId('sites.recipe.process.queue.restore')).toBeVisible();
  await page.getByTestId('sites.recipe.save').click();
  await expect(savedToast(page)).toContainText('Saved to');
  await expect(page.getByTestId('sites.recipe.process.queue.restore')).toBeVisible();
  await siteTab(page, 'overview');
  await expect(page.getByTestId('sites.process.reverb.origin')).toHaveText('Recipe');
  await expect(page.getByTestId('sites.process.horizon')).toHaveCount(0);
  await expect(page.getByTestId('sites.process.queue')).toHaveCount(0);
});

test('with no recipe, the suggestion and its sources show; with no project file, saving writes it first', async ({
  page,
}) => {
  await newProjectSite(page, '/Users/dev/Code/site', 'site');
  await siteTab(page, 'recipe');
  await expect(page.getByTestId('sites.recipe.state')).toContainText('No recipe yet');
  await expect(page.getByTestId('sites.recipe.suggestion.source.detected')).toContainText('processes.dev');
  await expect(page.getByTestId('sites.recipe.process.dev.run')).toHaveValue(/^\{pm\} run dev/);
  await expect(page.getByTestId('sites.recipe.approval')).toHaveCount(0);
  expect(await serious(page)).toEqual([]);

  await page.getByTestId('sites.recipe.save').click();
  await expect(page.getByTestId('shell.dialog.confirm')).toBeVisible();
  await page.getByTestId('shell.dialog.confirm').click();
  await expect(savedToast(page).filter({ hasText: 'Saved to' })).toBeVisible();
  await expect(page.getByTestId('sites.recipe.state')).toHaveCount(0);
  await expect(page.getByTestId('sites.recipe.suggestion.source.detected')).toHaveCount(0);
  // Its process is now the recipe's, and running it asks main's box first.
  await expect(page.getByTestId('sites.recipe.approval')).toContainText('dev: {pm} run dev');
});

test('a site without a Project keeps its own processes in Settings; they show with origin personal', async ({
  page,
}) => {
  await openSites(page);
  await page.getByTestId(`sites.sidebar.site.${SITES.blog}`).click();
  await expect(page.getByTestId('sites.header.name')).toHaveText('blog');
  await siteTab(page, 'recipe');
  await expect(page.getByTestId('sites.recipe.state')).toContainText('Project');
  await expect(page.getByTestId('sites.recipe.save')).toHaveCount(0);

  await siteTab(page, 'settings');
  await page.getByTestId('sites.settings.addProcess').click();
  await page.getByTestId('sites.settings.newProcess.key').fill('tail');
  await page.getByTestId('sites.settings.newProcess.run').fill('tail -f storage/logs/app.log');
  await page.getByTestId('sites.settings.newProcess.add').click();
  await expect(page.getByTestId('sites.settings.process.tail.run')).toHaveValue(
    'tail -f storage/logs/app.log',
  );
  await siteTab(page, 'overview');
  await expect(page.getByTestId('sites.process.tail.origin')).toHaveText('Yours');
  await showProcessDetails(page, 'tail');
  await expect(page.getByTestId('sites.process.tail.details')).toContainText('tail -f storage/logs/app.log');

  // Editing the command saves it (a command the contract refuses says why and isn't saved); Remove drops it again.
  await siteTab(page, 'settings');
  const run = page.getByTestId('sites.settings.process.tail.run');
  await run.fill('/usr/bin/tail -f storage/logs/app.log');
  await run.press('Enter');
  await expect(page.getByTestId('sites.settings.process.tail.run.error')).toBeVisible();
  await run.fill('tail -n 50 -f storage/logs/app.log');
  await run.press('Enter');
  await expect(page.getByTestId('sites.settings.process.tail.run.error')).toHaveCount(0);
  await siteTab(page, 'overview');
  await showProcessDetails(page, 'tail');
  await expect(page.getByTestId('sites.process.tail.details')).toContainText(
    'tail -n 50 -f storage/logs/app.log',
  );
  await siteTab(page, 'settings');
  await page.getByTestId('sites.settings.process.tail.remove').click();
  await expect(page.getByTestId('sites.settings.process.tail.run')).toHaveCount(0);
  await siteTab(page, 'overview');
  await expect(page.getByTestId('sites.process.tail')).toHaveCount(0);
});

test('a folder it can’t serve offers Add a process, which opens Settings to add one', async ({ page }) => {
  await openSites(page, { project: PROJECTS.broken });
  await page.getByTestId('sites.empty.addProject').click();
  await page.getByTestId('sites.add.submit').click();
  await expect(page.getByTestId('sites.empty.unknown')).toBeVisible();
  await page.getByTestId('sites.empty.addProcess').click();
  await expect(page.getByTestId('sites.tabs.settings')).toHaveAttribute('data-state', 'active');
  await expect(page.getByTestId('sites.settings.newProcess.key')).toBeFocused();
  await page.getByTestId('sites.settings.newProcess.key').fill('web');
  await page.getByTestId('sites.settings.newProcess.run').fill('{php} -S 127.0.0.1:{port}');
  await page.getByTestId('sites.settings.newProcess.port').click();
  await page.getByTestId('sites.settings.newProcess.add').click();
  await siteTab(page, 'overview');
  await expect(page.getByTestId('sites.empty.unknown')).toHaveCount(0);
  await expect(page.getByTestId('sites.process.web.origin')).toHaveText('Yours');
});

test('works from the keyboard alone', async ({ page }) => {
  await openSites(page, { project: PROJECTS.shop });
  // The tabs are a tablist: arrows move between them, and Recipe comes before Settings (the board's order).
  await openSiteDetails(page);
  await page.getByTestId('sites.tabs.settings').focus();
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByTestId('sites.tabs.recipe')).toHaveAttribute('data-state', 'active');
  await page.getByTestId('sites.recipe.process.horizon.run').focus();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type('{php} artisan horizon --quiet');
  // Tab moves on to the process's switches, then its Remove button.
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('sites.recipe.process.horizon.port')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('sites.recipe.process.horizon.start')).toBeFocused();
  await page.keyboard.press('Space');
  await expect(page.getByTestId('sites.recipe.process.horizon.start')).toHaveAttribute(
    'data-state',
    'checked',
  );
  await page.getByTestId('sites.recipe.save').focus();
  await page.keyboard.press('Enter');
  await expect(savedToast(page)).toContainText('Saved to');
  await expect(page.getByTestId('sites.recipe.approval')).toContainText(
    'horizon: {php} artisan horizon --quiet',
  );

  // Settings: Add a process, typed and added with Enter.
  await openSiteDetails(page);
  await page.getByTestId('sites.tabs.recipe').focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('sites.tabs.settings')).toHaveAttribute('data-state', 'active');
  await page.getByTestId('sites.settings.addProcess').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('sites.settings.newProcess.key')).toBeFocused();
  await page.keyboard.type('pail');
  await page.keyboard.press('Tab');
  await page.keyboard.type('{php} artisan pail');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('sites.settings.process.pail.run')).toHaveValue('{php} artisan pail');
});

for (const [theme, kind] of [
  ['graphite', 'dark'],
  ['graphite-light', 'light'],
] as const) {
  test(`screenshots (${theme})`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.emulateMedia({ colorScheme: kind, reducedMotion: 'reduce' });
    const pick = kind === 'dark' ? 'appearance.darkTheme' : 'appearance.lightTheme';
    await openSites(page, { project: PROJECTS.shop, settings: { 'appearance.theme': kind, [pick]: theme } });
    await siteTab(page, 'recipe');
    await expect(page.getByTestId('sites.recipe.approval')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`sites-recipe-${theme}.png`), fullPage: true });
    await siteTab(page, 'settings');
    await page.getByTestId('sites.settings.addProcess').click();
    await page.getByTestId('sites.settings.newProcess.key').fill('pail');
    await page.getByTestId('sites.settings.newProcess.run').fill('{php} artisan pail');
    await page.getByTestId('sites.settings.newProcess.add').click();
    await expect(page.getByTestId('sites.settings.process.pail.run')).toBeVisible();
    await page.screenshot({
      path: testInfo.outputPath(`sites-settings-processes-${theme}.png`),
      fullPage: true,
    });
    await siteTab(page, 'overview');
    await expect(page.getByTestId('sites.process.pail.origin')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`sites-overview-origins-${theme}.png`) });
  });
}
