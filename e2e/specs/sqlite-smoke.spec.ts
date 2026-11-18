import { existsSync } from 'node:fs';
import path from 'node:path';

import { expect, test } from '../fixtures/app';
import { Grid, pagesFor } from '../pages';
import { loadFixture, querySql } from '../seed/fixtures';
import { stubFileDialogs, userFolder } from './helpers';

// The first smoke flow (WP 2.9 item 7): launch → create a SQLite connection → open a table → edit a cell → commit
// → run a query → see the results. The database file is a new one from the form's New…, as the user makes it.

test('launch, create a SQLite connection in the form, connect and see its tables', async ({
  page,
  app,
  core,
}) => {
  const { welcome, explorer } = pagesFor(page);
  const form = await welcome.newConnection();
  await form.engine('sqlite');
  await form.name('smoke');
  const file = path.join(userFolder(), 'smoke.sqlite');
  await stubFileDialogs(app, { save: file });
  await form.chooseFile('field.file', file, 'new');
  // New… names a file that isn't there yet: Test leaves it alone, and Save makes it (hunt 5, design call 9).
  await form.showAdvanced();
  await expect(form.field('options.create')).toHaveAttribute('aria-checked', 'true');
  await expect(await form.test()).toContainText("The file doesn't exist yet. Save creates it.");
  expect(existsSync(file)).toBe(false);
  await form.save();
  expect(existsSync(file)).toBe(true);

  const { connections } = await core.connections.list();
  const smoke = connections.find((connection) => connection.name === 'smoke');
  if (!smoke) throw new Error('The saved connection is missing.');
  await loadFixture(core, smoke.id, 'sqlite');

  await welcome.connect('smoke');
  await explorer.expectConnected('smoke');
  await explorer.filter('suite_');
  await expect(explorer.node('suite_customers')).toBeVisible();
  await expect(explorer.node('suite_orders')).toBeVisible();
});

test('open a table, edit a cell, commit, run a query and see the results', async ({ page, app, core }) => {
  const { welcome, explorer, grid, editsReview, shell, editor } = pagesFor(page);
  const form = await welcome.newConnection();
  await form.engine('sqlite');
  await form.name('smoke');
  const file = path.join(userFolder(), 'smoke.sqlite');
  await stubFileDialogs(app, { save: file });
  await form.chooseFile('field.file', file, 'new');
  await form.save();
  const { connections } = await core.connections.list();
  const smoke = connections.find((connection) => connection.name === 'smoke');
  if (!smoke) throw new Error('The saved connection is missing.');
  await loadFixture(core, smoke.id, 'sqlite');

  await welcome.connect('smoke');
  await explorer.open('suite_customers');
  await grid.waitForRows();
  expect(await grid.cellText(0, 'name')).toBe('Ada');
  await grid.edit(0, 'name', 'Ada Lovelace');
  expect(await grid.isDirty(0, 'name')).toBe(true);

  // Commit (tableBrowser.commit, Mod+S) shows the exact SQL for review first.
  await page.keyboard.press('ControlOrMeta+S');
  expect((await editsReview.statementTexts()).join('\n')).toMatch(/UPDATE/i);
  await editsReview.commit();
  expect(await querySql(core, smoke.id, 'SELECT name FROM suite_customers WHERE id = 1')).toEqual([
    ['Ada Lovelace'],
  ]);

  await shell.runCommand('New query', 'query.newTab');
  await editor.type('SELECT name FROM suite_customers WHERE id = 1');
  await editor.run();
  const results = new Grid(page, page.getByTestId('grid.root').last());
  await results.waitForRows();
  expect(await results.cellText(0, 'name')).toBe('Ada Lovelace');
});
