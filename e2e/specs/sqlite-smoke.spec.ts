import path from 'node:path';

import { expect, test } from '../fixtures/app';
import { Grid, pagesFor } from '../pages';
import { loadFixture, querySql } from '../seed/fixtures';

// The first smoke flow (WP 2.9 item 7): launch → create a SQLite connection → open a table → edit a cell → commit
// → run a query → see the results.

test('launch, create a SQLite connection in the form, connect and see its tables', async ({
  page,
  core,
  dataDir,
}) => {
  const { welcome, explorer } = pagesFor(page);
  const form = await welcome.newConnection();
  await form.engine('sqlite');
  await form.name('smoke');
  await form.fill({ file: path.join(dataDir, 'smoke.sqlite') });
  await form.showAdvanced();
  await form.setSwitch('options.create', true);
  await expect(await form.test()).toContainText('Ready');
  await form.save();

  const { connections } = await core.connections.list();
  const smoke = connections.find((connection) => connection.name === 'smoke');
  if (!smoke) throw new Error('The saved connection is missing.');
  await loadFixture(core, smoke.id, 'sqlite');

  await welcome.connect('smoke');
  await explorer.expectConnected('smoke');
  await explorer.filter('ft_');
  await expect(explorer.node('ft_customers')).toBeVisible();
  await expect(explorer.node('ft_orders')).toBeVisible();
});

// The table half passes since WP 2.2; in the built app the query result grid (WP 2.3a) renders its row without cells,
// so the last step can't read the result yet (WP 3.2).
test.fixme('open a table, edit a cell, commit, run a query and see the results (query result grid shows no cells, WP 3.2)', async ({
  page,
  core,
  dataDir,
}) => {
  const { welcome, explorer, grid, editsReview, shell, editor } = pagesFor(page);
  const form = await welcome.newConnection();
  await form.engine('sqlite');
  await form.name('smoke');
  await form.fill({ file: path.join(dataDir, 'smoke.sqlite') });
  await form.showAdvanced();
  await form.setSwitch('options.create', true);
  await form.save();
  const { connections } = await core.connections.list();
  const smoke = connections.find((connection) => connection.name === 'smoke');
  if (!smoke) throw new Error('The saved connection is missing.');
  await loadFixture(core, smoke.id, 'sqlite');

  await welcome.connect('smoke');
  await explorer.open('ft_customers');
  await grid.waitForRows();
  expect(await grid.cellText(0, 'name')).toBe('Ada');
  await grid.edit(0, 'name', 'Ada Lovelace');
  expect(await grid.isDirty(0, 'name')).toBe(true);

  // Commit (tableBrowser.commit, Mod+S) shows the exact SQL for review first.
  await page.keyboard.press('ControlOrMeta+S');
  expect((await editsReview.statementTexts()).join('\n')).toMatch(/UPDATE/i);
  await editsReview.commit();
  expect(await querySql(core, smoke.id, 'SELECT name FROM ft_customers WHERE id = 1')).toEqual([
    ['Ada Lovelace'],
  ]);

  await shell.runCommand('New query', 'query.newTab');
  await editor.type('SELECT name FROM ft_customers WHERE id = 1');
  await editor.run();
  const results = new Grid(page, page.getByTestId('grid.root').last());
  await results.waitForRows();
  expect(await results.cellText(0, 'name')).toBe('Ada Lovelace');
});
