import { expect, test } from '../fixtures/app';
import { querySql } from '../seed/fixtures';
import { newQuery, openSqlite } from './helpers';

// WP 5.13 (query parameters) against the real core and driver: the values typed in the dialog reach the database as
// bound values, so text that reads like SQL stays a value, and history keeps them. Binding on Postgres and MySQL is
// the drivers' conformance group bindParameters (WP 5.13 PR 3).

test.describe('on SQLite', () => {
  test.use({ requires: ['sqlite'] });

  test(
    'runs with the typed values bound, a value that reads like SQL included, and history keeps them',
    { tag: ['@PARAM-2', '@PARAM-3', '@PARAM-4'] },
    async ({ page, core, pick }) => {
      const connection = await openSqlite(page, core, pick);
      const editor = await newQuery(page);
      await editor.type('SELECT :name AS a, ? AS b');
      await page.keyboard.press('ControlOrMeta+Enter');
      const hostile = "O'Brien'; DROP TABLE customers; --";
      await page.getByTestId('query.params.value.name').fill(hostile);
      await page.getByTestId('query.params.value.1').fill('42');
      await page.getByTestId('query.params.run').click();
      await expect(page.getByTestId('query.params.dialog')).toBeHidden();

      await expect
        .poll(async () => (await core.history.search({ connectionId: connection.id, limit: 1 }))[0]?.params)
        .toEqual({ name: hostile, '1': 42 });
      // The value was bound, not run: the table is still there.
      expect((await querySql(core, connection.id, 'SELECT count(*) AS n FROM customers'))[0]?.[0]).not.toBe(
        0,
      );

      // The next run asks again, prefilled.
      await editor.content.click();
      await page.keyboard.press('ControlOrMeta+Enter');
      await expect(page.getByTestId('query.params.value.name')).toHaveValue(hostile);
      await page.keyboard.press('Escape');
    },
  );
});
