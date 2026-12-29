import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { brand } from '@suite/brand';
import type { Page } from '@playwright/test';

import { expect, reloadApp, test } from '../fixtures/app';
import { pagesFor } from '../pages';
import { sqliteConnection } from '../seed/connections';
import { stubFileDialogs, userFolder } from './helpers';

// Suite integration §7 (I4): Projects behind labs.projects, against the real core. Open a folder as a Project, add an
// environment, link a connection (the start page lists it under the Project, UI-4a), switch environments (the accent
// follows), save the project file and edit it outside the app, and restore a window whose Project's folder is gone.

/** The start page's Project headings: gone since a Project is a workspace (UI-19). */
const PROJECT_HEADINGS = '[data-testid^="connections.tree.row.project:"]';

const accent = (page: Page): Promise<string> =>
  page.evaluate(() => document.documentElement.style.getPropertyValue('--accent-window'));

test('flag off: the title bar has no pickers, and the welcome view is as before', async ({ page, core }) => {
  await core.settings.set({ key: 'labs.projects', value: false });
  await expect(pagesFor(page).welcome.root).toBeVisible();
  await expect(page.getByTestId('shell.titlebar')).toBeVisible();
  await expect(page.getByTestId('projects.picker.trigger')).toHaveCount(0);
  await expect(page.locator(PROJECT_HEADINGS)).toHaveCount(0);
});

test('a Project: environments, links, the accent, the project file and a missing folder', async ({
  app,
  page,
  core,
  pick,
}) => {
  const { shell } = pagesFor(page);
  const root = path.join(userFolder(), 'shop');
  mkdirSync(root);
  const connection = await sqliteConnection(core, pick, { name: 'shop-local' });
  // The window reads saved connections when it starts; one saved through the core comes in on a reload.
  await reloadApp(page);
  await core.settings.set({ key: 'labs.projects', value: true });
  await expect(page.getByTestId('projects.picker.trigger')).toBeVisible();

  // Open the folder as a Project, with a second environment.
  await stubFileDialogs(app, { directory: root });
  await page.getByTestId('projects.picker.trigger').click();
  await page.getByTestId('projects.picker.openFolder').click();
  await expect(page.getByTestId('projects.openFolder.name')).toHaveValue('shop');
  await page.getByTestId('projects.environments.add').click();
  await page.getByTestId('projects.environments.name.new-environment').fill('Production');
  await page.getByTestId('projects.environments.tag.new-environment.production').click();
  await page.getByTestId('projects.openFolder.create').click();
  await expect(page.getByTestId('projects.picker.trigger')).toContainText('shop');
  await expect(page.getByTestId('projects.environment.trigger')).toHaveAccessibleName(
    'Environment: Local (Local)',
  );
  await expect.poll(() => accent(page)).toBe('var(--env-local)');

  // Link the connection to Local on the Project page, from the environment's ··· menu.
  await shell.runCommand('Show Project overview', 'projects.showOverview');
  await page.getByTestId('projects.overview.environment.local.more').click();
  await page.getByTestId('projects.overview.linkExisting.local').click();
  await page.getByTestId(`projects.overview.linkTarget.local.${connection.id}`).click();
  await expect(page.getByTestId(`projects.overview.link.database.connection.${connection.id}`)).toBeVisible();

  // Write project file (in the page's ··· menu), then edit the file outside the app: the page follows.
  await page.getByTestId('projects.page.header.more').click();
  await page.getByTestId('projects.file.save').click();
  await expect(page.getByTestId('projects.overview.folder')).toHaveAttribute('data-file-state', 'ok');
  const file = path.join(root, `.${brand.executableName}`, 'project.json');
  const written = JSON.parse(readFileSync(file, 'utf8')) as { environments: { key: string; name: string }[] };
  expect(written.environments.map((e) => e.key)).toEqual(['local', 'new-environment']);
  writeFileSync(
    file,
    `${JSON.stringify({ ...written, environments: written.environments.map((e) => (e.key === 'local' ? { ...e, name: 'Laptop' } : e)) }, null, 2)}\n`,
  );
  await expect(page.getByTestId('projects.overview.environment.local')).toContainText('Laptop');
  await page.getByTestId('projects.overview').press('Escape');
  await expect(page.getByTestId('projects.overview')).toBeHidden();

  // The start page lists only the Project's databases (UI-19: a Project is a workspace); switching environment moves
  // the accent.
  await expect(page.locator(PROJECT_HEADINGS)).toHaveCount(0);
  await expect(page.getByTestId('connections.tree').getByRole('treeitem').first()).toHaveAttribute(
    'data-testid',
    `connections.tree.row.${connection.id}`,
  );
  await expect(page.getByTestId('connections.welcome.summary')).toContainText('1 database in shop.');
  await page.getByTestId('projects.environment.trigger').click();
  await page.getByTestId('projects.environment.new-environment').click();
  await expect.poll(() => accent(page)).toBe('var(--env-production)');
  await expect(page.getByTestId(`connections.tree.row.${connection.id}`)).toBeVisible();

  // A window restored on a Project whose folder is gone shows No project.
  rmSync(root, { recursive: true, force: true });
  await reloadApp(page);
  await expect(page.getByTestId('projects.picker.trigger')).toContainText('No Project');
  await expect(page.getByTestId('projects.environment.trigger')).toHaveCount(0);
  await expect.poll(() => accent(page)).toBe('');
});

// 2.84.0 (workflow 5), against the real core: the Project page's `.env` notice offers Add as a connection, which opens
// {applet.database}'s form filled from the Project root's `.env`. The password stays in the core ("From .env"); Save
// stores it and links the connection to the Project's Local environment.
test('Add as a connection fills the form from the Project’s .env, and Save links it to Local', async ({
  app,
  page,
  core,
}) => {
  const { shell } = pagesFor(page);
  const root = path.join(userFolder(), 'migrationexplorer');
  mkdirSync(root);
  writeFileSync(
    path.join(root, '.env'),
    [
      'APP_NAME=MigrationExplorer',
      'DB_CONNECTION=mysql',
      'DB_HOST=127.0.0.1',
      'DB_PORT=3306',
      'DB_DATABASE=migrationexplorer',
      'DB_USERNAME=root',
      'DB_PASSWORD=e2e-not-shown',
    ].join('\n'),
  );
  await core.settings.set({ key: 'labs.projects', value: true });
  await expect(page.getByTestId('projects.picker.trigger')).toBeVisible();
  await stubFileDialogs(app, { directory: root });
  await page.getByTestId('projects.picker.trigger').click();
  await page.getByTestId('projects.picker.openFolder').click();
  await expect(page.getByTestId('projects.openFolder.name')).toHaveValue('migrationexplorer');
  await page.getByTestId('projects.openFolder.create').click();

  await shell.runCommand('Show Project overview', 'projects.showOverview');
  await expect(page.getByTestId('projects.overview.envSuggestion')).toContainText('migrationexplorer');
  await page.getByTestId('projects.overview.addConnection').click();
  await expect(page.getByTestId('connections.form.fromEnv')).toBeVisible();
  await expect(page.getByTestId('connections.form.name')).toHaveValue('migrationexplorer');
  await expect(page.getByTestId('connections.form.field.host')).toHaveValue('127.0.0.1');
  await expect(page.getByTestId('connections.form.field.database')).toHaveValue('migrationexplorer');
  await expect(page.getByTestId('connections.form.field.user')).toHaveValue('root');
  await expect(page.getByTestId('connections.form.secret.dbPassword')).toHaveAttribute(
    'placeholder',
    'From .env',
  );
  await expect(page.getByTestId('connections.form.body')).not.toContainText('e2e-not-shown');

  await page.getByTestId('connections.form.save').click();
  await expect(page.getByTestId('connections.form')).toBeHidden();
  const saved = (await core.connections.list()).connections.find((c) => c.name === 'migrationexplorer');
  expect(saved?.storedSecrets).toEqual(['dbPassword']);
  await shell.runCommand('Show Project overview', 'projects.showOverview');
  await expect(page.getByTestId(`projects.overview.link.database.connection.${saved!.id}`)).toBeVisible();
});
