import { expect, type Locator, type Page } from '@playwright/test';

import { leaveHome, type MockApp, openApp, openPalette, runFromPalette, test } from './_harness';

// Suite integration I4 (§5.1, §5.6), Review Focus 3, and design language D3: the pickers behind labs.projects in the
// always-shown title bar, in a narrow window, and the accent following the environment. Light and dark screenshots go
// to test-results/.

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

/** Turns labs.projects on the way a test or the e2e suite does: in the core's settings, then a reload. */
async function withProjects(page: Page): Promise<void> {
  await openApp(page, app, { scenario: 'projects' });
  await page.evaluate(() =>
    localStorage.setItem('suite.mock.v1.projects.settings', JSON.stringify({ 'labs.projects': true })),
  );
  await page.reload();
  await leaveHome(page);
  await expect(page.getByTestId('projects.picker.trigger')).toBeVisible();
}

const LONG = 'a-project-with-a-really-quite-remarkably-long-name-for-a-narrow-window';

test('flag off: the sidebar without the Project switcher', async ({ page }) => {
  await openApp(page, app, { scenario: 'projects', settings: { 'labs.projects': false } });
  await expect(page.getByTestId('shell.welcome')).toBeVisible();
  await expect(page.getByTestId('shell.titlebar')).toBeVisible();
  await expect(page.getByTestId('shell.switcher')).toBeVisible();
  await expect(page.getByTestId('projects.picker.trigger')).toHaveCount(0);
});

test('the switcher truncates a long name, collapses to an icon in a narrow window, and the accent follows', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await withProjects(page);

  // A Project with a long name, opened from a folder (the mock accepts temp folders).
  await page.getByTestId('projects.picker.trigger').click();
  await page.getByTestId('projects.picker.openFolder').click();
  await page.getByTestId('shell.dialog.input').fill(`/tmp/${LONG}`);
  await page.getByTestId('shell.dialog.confirm').click();
  await page.getByTestId('projects.openFolder.name').fill(LONG);
  await page.getByTestId('projects.environments.name.local').fill('Production with a long environment name');
  await page.getByTestId('projects.environments.tag.local.production').click();
  await page.getByTestId('projects.openFolder.create').click();
  await expect(page.getByTestId('projects.openFolder')).toBeHidden();

  // UI design pass §1.1: the Project's name in a white button at the top of the sidebar, and its environment on a
  // slim line under it.
  const project = page.getByTestId('projects.picker.trigger');
  await expect(project).toContainText(LONG.slice(0, 10));
  await expect(project).toHaveAccessibleName(`Project: ${LONG}`);
  const environment = page.getByTestId('projects.environment.trigger');
  await expect(environment).toHaveAccessibleName(/^Environment: Production with/);
  const truncated = await project.locator('span.truncate').evaluate((el) => el.scrollWidth > el.clientWidth);
  expect(truncated).toBe(true);
  const sidebar = await page.getByTestId('shell.switcher').boundingBox();
  for (const button of [await project.boundingBox(), await environment.boundingBox()])
    expect(sidebar && button && button.x + button.width <= sidebar.x + sidebar.width).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('switcher-1280.png') });

  // Below 900 px the sidebar is icons; the switcher's words move to its tooltip and accessible name.
  await page.setViewportSize({ width: 640, height: 600 });
  await expect(page.getByTestId('shell.switcher')).toHaveAttribute('data-collapsed', '');
  await expect(project).toHaveAccessibleName(new RegExp(`^Project: ${LONG}`));
  await project.hover();
  await expect(page.getByText(`Project: ${LONG}`).first()).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(640);
  await page.screenshot({ path: testInfo.outputPath('switcher-640.png') });
  // The title bar is a drag region; its controls aren't.
  const bar = page.getByTestId('shell.titlebar');
  expect((await bar.boundingBox())?.height).toBe(44);
  expect(await bar.evaluate((el) => getComputedStyle(el).getPropertyValue('-webkit-app-region'))).toBe(
    'drag',
  );
  expect(
    await page
      .getByTestId('shell.titlebar.items')
      .evaluate((el) => getComputedStyle(el).getPropertyValue('-webkit-app-region')),
  ).toBe('no-drag');

  await expect
    .poll(() => page.evaluate(() => document.documentElement.style.getPropertyValue('--accent-window')))
    .toBe('var(--env-production)');

  await page.emulateMedia({ colorScheme: 'light' });
  await page.screenshot({ path: testInfo.outputPath('titlebar-light.png') });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.screenshot({ path: testInfo.outputPath('titlebar-dark.png') });
});

/** Whether the element's content runs past its box. */
const overflows = (locator: Locator): Promise<boolean> =>
  locator.evaluate((el) => el.scrollWidth > el.clientWidth);

test('a long folder path stays inside the Open folder dialog and the Project overview', async ({ page }) => {
  await withProjects(page);
  const rootPath = `/tmp/${'nested-folder/'.repeat(20)}project-shop-01`;
  expect(rootPath).toHaveLength(300);
  await page.getByTestId('projects.picker.trigger').click();
  await page.getByTestId('projects.picker.openFolder').click();
  await page.getByTestId('shell.dialog.input').fill(rootPath);
  await page.getByTestId('shell.dialog.confirm').click();

  // Nothing in the dialog runs past it, and the dialog stays in the window.
  const dialog = page.getByTestId('projects.openFolder');
  await expect(dialog).toBeInViewport({ ratio: 1 });
  expect(await overflows(dialog)).toBe(false);
  // The path line keeps its start and the folder name, elides the middle, and shows the whole path on hover.
  const path = page.getByTestId('projects.openFolder.path');
  await expect(path).toHaveAttribute('title', rootPath);
  expect(await overflows(path.locator('span').first())).toBe(true);
  expect(await overflows(path.locator('span').last())).toBe(false);
  await expect(path.locator('span').last()).toHaveText('/project-shop-01');

  const create = page.getByTestId('projects.openFolder.create');
  await expect(create).toBeInViewport({ ratio: 1 });
  await create.click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId('projects.picker.trigger')).toContainText('project-shop-01');

  // The Project page's folder sentence doesn't push its actions out of the window either.
  await runFromPalette(page, 'Show Project overview');
  const overview = page.getByTestId('projects.overview');
  await expect(page.getByTestId('projects.overview.folder')).toContainText('project-shop-01');
  expect(await overflows(overview)).toBe(false);
  await expect(page.getByTestId('projects.overview.editEnvironments')).toBeInViewport({ ratio: 1 });
  await expect(page.getByTestId('projects.page.header.more')).toBeInViewport({ ratio: 1 });
});

test('switching environment changes the accent; the start page lists the Project’s databases', async ({
  page,
}) => {
  await withProjects(page);
  await page.getByTestId('projects.picker.trigger').click();
  // The menu anchors under the sidebar's switcher, on screen.
  await expect(page.getByTestId('projects.picker.menu')).toBeInViewport({ ratio: 1 });
  await page.getByTestId('projects.picker.project.0191f0a0-0000-7000-8000-00000000b001').click();
  await page.getByTestId('projects.environment.trigger').click();
  await page.getByTestId('projects.environment.staging').click();
  await expect
    .poll(() => page.evaluate(() => document.documentElement.style.getPropertyValue('--accent-window')))
    .toBe('var(--env-staging)');
  // A Project is a workspace (UI-19): the start page lists only shop's databases, with no Project heading.
  await expect(page.locator('[data-testid^="connections.tree.row.project:"]')).toHaveCount(0);
  await expect(page.getByTestId('connections.welcome.summary')).toContainText('databases in shop.');
});

test('palette verbs act on the Project and environment (suite principles §5.4)', async ({ page }) => {
  await withProjects(page);
  await page.getByTestId('projects.picker.trigger').click();
  await page.getByTestId('projects.picker.project.0191f0a0-0000-7000-8000-00000000b001').click();
  await page.getByTestId('projects.environment.trigger').click();
  await page.getByTestId('projects.environment.staging').click();
  await openPalette(page);
  await expect(page.getByTestId('shell.palette.scope')).toContainText('shop · Staging');
  await page.getByTestId('shell.palette.input').fill('timeline');
  await expect(page.getByTestId('shell.palette.verb.shell.openTimeline')).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('projects.timeline')).toBeVisible();
  await expect(page.getByTestId('projects.timeline.filter.environment')).toHaveAttribute(
    'data-value',
    'staging',
  );
});

// 2.84.0 (workflow 5): the Project page's `.env` notice hands the Project to {applet.database}'s new-connection form,
// filled from the Project's `.env` by the core, its password left there; nothing is saved until Save.
test('Add as a connection on the .env notice opens the form filled from the Project’s .env', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await withProjects(page);
  await page.getByTestId('projects.picker.trigger').click();
  await page.getByTestId('projects.picker.project.0191f0a0-0000-7000-8000-00000000b001').click();
  await runFromPalette(page, 'Show Project overview');
  await expect(page.getByTestId('projects.overview.envSuggestion')).toBeVisible();
  await page.getByTestId('projects.overview.addConnection').click();

  await expect(page.getByTestId('connections.form.fromEnv')).toContainText("Filled from shop's .env.");
  await expect(page.getByTestId('connections.form.name')).toHaveValue('shop');
  await expect(page.getByTestId('connections.form.field.host')).toHaveValue('127.0.0.1');
  await expect(page.getByTestId('connections.form.field.database')).toHaveValue('shop');
  await expect(page.getByTestId('connections.form.secret.dbPassword')).toHaveAttribute(
    'placeholder',
    'From .env',
  );
  await expect(page.getByTestId('connections.form.environment.local')).toHaveAttribute(
    'aria-checked',
    'true',
  );
  expect(errors).toEqual([]);
});
