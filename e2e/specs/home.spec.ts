import { mkdirSync } from 'node:fs';
import path from 'node:path';

import { expect, test, waitForStart } from '../fixtures/app';
import { pagesFor } from '../pages';
import { sqliteConnection } from '../seed/connections';
import { newQuery, userFolder } from './helpers';

// Home (UI design pass §3, boards Home and FirstRun): the app opens on Home, the welcome until there is a Project; a
// Project's Home names it, opens its settings and each applet; ⌘⌥0 returns to it and ⌘⌥1 back to the tabs behind it.

test.use({ startOnHome: true });

test('the app opens on Home, the welcome while there is no Project, and again after a reload', async ({
  page,
}) => {
  const { home } = pagesFor(page);
  await expect(home.root).toBeVisible();
  await expect(page.getByRole('main', { name: 'Home' })).toBeVisible();
  await expect(home.tile).toHaveAttribute('aria-current', 'page');
  await expect(page.getByTestId('home.empty')).toBeVisible();
  await expect(home.choice('connect')).toBeVisible();
  await page.reload();
  await waitForStart(page);
  await expect(home.root).toBeVisible();
});

test("a Project's Home names it, lists its tools and opens its settings", async ({ page, core, pick }) => {
  const { home } = pagesFor(page);
  const root = path.join(userFolder(), 'shop');
  mkdirSync(root);
  await core.settings.set({ key: 'labs.projects', value: true });
  await pick('project', [root]);
  const project = await core.projects.create({ rootPath: root, name: 'shop' });
  await home.useProject(project.id);
  await expect(home.title).toHaveText('shop');
  await expect(home.section('tools')).toContainText('Your tools for shop');
  await expect(home.toolState('database')).toHaveText('No databases linked yet');
  await page.getByTestId('home.action.projectSettings').click();
  await expect(page.getByTestId('projects.overview')).toBeVisible();
  await expect(page.getByTestId('projects.overview.name')).toHaveText('shop');
});

test('a row opens its applet', async ({ page, core, pick }) => {
  const { home } = pagesFor(page);
  const root = path.join(userFolder(), 'shop');
  mkdirSync(root);
  await core.settings.set({ key: 'labs.projects', value: true });
  await pick('project', [root]);
  const project = await core.projects.create({ rootPath: root, name: 'shop' });
  await home.useProject(project.id);
  await home.tool('database').click();
  await expect(home.root).toHaveCount(0);
  await expect(page.getByTestId('connections.welcome')).toBeVisible();
});

test('⌘⌥0 returns to Home and ⌘⌥1 to the tabs behind it', async ({ page, core, pick }) => {
  const { home, explorer, shell, welcome } = pagesFor(page);
  await sqliteConnection(core, pick, { name: 'shop' });
  await page.reload();
  await waitForStart(page);
  await home.leave();
  await welcome.connect('shop');
  await explorer.expectConnected('shop');
  const editor = await newQuery(page);
  await editor.type('SELECT 42;');

  await home.show();
  await expect(home.tile).toHaveAttribute('aria-current', 'page');
  await home.leave();
  await expect(shell.tabs()).toHaveCount(1);
  await expect.poll(() => editor.text()).toContain('SELECT 42;');
});
