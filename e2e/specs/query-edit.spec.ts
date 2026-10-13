import type { Page } from '@playwright/test';
import type { CoreClient } from '@suite/rpc';

import { expect, reloadApp, test } from '../fixtures/app';
import { Grid, pagesFor } from '../pages';
import { sqliteConnection } from '../seed/connections';
import { loadFixture, querySql } from '../seed/fixtures';

// Editing a query result in place (WP 3.1 acceptance criterion 4, SQL-15, SAFE-5): run a single-table select, edit a
// cell, add a row and delete one in the result grid, review the exact SQL and commit it, run again and see the
// changes; a join says why it can't be edited.

const TAGS = { tag: ['@SQL-15', '@SAFE-5'] };

/** An action of the result's edit bar (`query.result.<resultId>.edits.<name>`). */
const editAction = (page: Page, name: string) =>
  page.locator(`[data-testid^="query.result."][data-testid$=".edits.${name}"]`);

async function editResult(page: Page, core: CoreClient, connectionId: string, name: string): Promise<void> {
  const { welcome, explorer, shell, editor, editsReview } = pagesFor(page);
  await welcome.connect(name);
  await explorer.expectConnected(name);
  await shell.runCommand('New query', 'query.newTab');
  await editor.type('SELECT * FROM suite_customers ORDER BY id');
  await editor.run();
  const results = new Grid(page, page.getByTestId('grid.root').last());
  await results.waitForRows();
  expect(await results.cellText(0, 'name')).toBe('Ada');

  // Edit a cell, add a row and delete one: all staged, counted on the badge.
  await results.edit(0, 'name', 'Ada Lovelace');
  expect(await results.isDirty(0, 'name')).toBe(true);
  await editAction(page, 'addRow').click();
  await results.edit(3, 'id', '4');
  await results.edit(3, 'email', 'edsger@example.com');
  await results.edit(3, 'name', 'Edsger');
  await results.select(2, 'name');
  await editAction(page, 'delete').click();
  await expect(editAction(page, 'pending')).toHaveText('3 changes');

  // Review shows the exact statements; commit runs them.
  await editAction(page, 'review').click();
  const statements = (await editsReview.statementTexts()).join('\n');
  expect(statements).toMatch(/DELETE FROM/i);
  expect(statements).toMatch(/UPDATE .*suite_customers/i);
  expect(statements).toMatch(/INSERT INTO .*suite_customers/i);
  await editsReview.commit();
  await expect(editAction(page, 'pending')).toBeHidden();
  expect(await querySql(core, connectionId, 'SELECT id, name FROM suite_customers ORDER BY id')).toEqual([
    [1, 'Ada Lovelace'],
    [2, 'Grace'],
    [4, 'Edsger'],
  ]);

  // Running again shows the database's rows.
  await editor.run();
  await expect.poll(() => results.cellText(2, 'name')).toBe('Edsger');
  expect(await results.cellText(0, 'name')).toBe('Ada Lovelace');

  // A join isn't editable, and says why.
  await editor.type(
    'SELECT c.id, o.amount FROM suite_customers c JOIN suite_orders o ON o.customer_id = c.id',
  );
  await editor.run();
  await expect(page.locator('[data-testid^="query.result."][data-testid$=".notEditable"]')).toContainText(
    'more than one table',
  );
}

test.describe('editable query results', () => {
  test.describe('on SQLite', () => {
    test.use({ requires: ['sqlite'] });
    test('edit, insert, delete and commit through a query result', TAGS, async ({ page, core, dataDir }) => {
      const connection = await sqliteConnection(core, dataDir, { name: 'edits' });
      await loadFixture(core, connection.id, 'sqlite');
      await reloadApp(page);
      await editResult(page, core, connection.id, 'edits');
    });
  });

  test.describe('on Postgres', () => {
    test.use({ requires: ['postgres'] });
    test(
      'edit, insert, delete and commit through a query result',
      TAGS,
      async ({ page, core, databases }) => {
        const pg = await databases.create('postgres');
        await loadFixture(core, pg.connection.id, 'postgres');
        await reloadApp(page);
        await editResult(page, core, pg.connection.id, pg.connection.name);
      },
    );
  });
});
