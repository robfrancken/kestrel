import { mkdirSync } from 'node:fs';
import path from 'node:path';

import { expect, test, waitForStart } from '../fixtures/app';
import { pagesFor } from '../pages';
import { sqliteConnection } from '../seed/connections';
import { newQuery } from './helpers';

// Home (home design H1–H4, §4): the app opens on Home; a connection and a Project overview open from it; ⌘⌥0 returns to
// it and ⌘⌥1 back to the tabs behind it.

test.use({ startOnHome: true });

test('the app opens on Home, and again after a reload', async ({ page }) => {
  const { home } = pagesFor(page);
  await expect(home.root).toBeVisible();
  await expect(page.getByRole('main', { name: 'Home' })).toBeVisible();
  await expect(home.tile).toHaveAttribute('aria-current', 'page');
  await page.reload();
  await waitForStart(page);
  await expect(home.root).toBeVisible();
});

test('a connection opens from its Home card', async ({ page, core, dataDir }) => {
  const { home, explorer } = pagesFor(page);
  const connection = await sqliteConnection(core, dataDir, { name: 'shop' });
  // The window reads saved connections when it starts; one saved through the core comes in on a reload.
  await page.reload();
  await waitForStart(page);
  await home.card('connection', connection.id).click();
  await expect(home.root).toHaveCount(0);
  await explorer.expectConnected('shop');
});

test('a Project overview opens from its Home card', async ({ page, core, dataDir }) => {
  const { home } = pagesFor(page);
  const root = path.join(dataDir, 'shop');
  mkdirSync(root);
  await core.settings.set({ key: 'labs.projects', value: true });
  const project = await core.projects.create({ rootPath: root, name: 'shop' });
  await home.card('project', project.id).click();
  await expect(page.getByTestId('projects.overview')).toBeVisible();
  await expect(page.getByTestId('projects.overview.name')).toHaveText('shop');
});

test('⌘⌥0 returns to Home and ⌘⌥1 to the tabs behind it', async ({ page, core, dataDir }) => {
  const { home, explorer, shell } = pagesFor(page);
  const connection = await sqliteConnection(core, dataDir, { name: 'shop' });
  await page.reload();
  await waitForStart(page);
  await home.card('connection', connection.id).click();
  await explorer.expectConnected('shop');
  const editor = await newQuery(page);
  await editor.content.click();
  await page.keyboard.type('SELECT 42;');

  await home.show();
  await expect(home.tile).toHaveAttribute('aria-current', 'page');
  await home.leave();
  await expect(shell.tabs()).toHaveCount(1);
  await expect.poll(() => editor.text()).toContain('SELECT 42;');
});
