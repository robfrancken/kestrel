import { expect, reloadApp, test } from '../fixtures/app';
import { pagesFor } from '../pages';
import { loadFixture, querySql } from '../seed/fixtures';
import { newQuery, openSaved, openSqlite } from './helpers';

// WP 5.13 (query parameters) against the real core and driver: the values typed in the dialog reach the database as
// bound values, so text that reads like SQL stays a value, and history keeps them. Binding on Postgres and MySQL is
// the drivers' conformance group bindParameters (WP 5.13 PR 3). The app asks only for real parameters, never for text,
// comments or casts that look like them (PARAM-1; the 100+ case corpus is sql-tools' unit tests). The values dialog and
// the snippets panel work from the keyboard, with light and dark screenshots (PARAM-5; the axe screens are in the
// browser suite).

/** The values dialog's fields, by parameter name. */
const valueOf = (page: Parameters<typeof newQuery>[0], key: string) =>
  page.getByTestId(`query.params.value.${key}`);

/** Runs `sql`, expects the dialog to ask for `n` only, runs it with 7, and checks history bound exactly that. */
async function asksOnlyForN(
  page: Parameters<typeof newQuery>[0],
  core: Parameters<typeof querySql>[0],
  connectionId: string,
  sql: string,
  others: string[],
): Promise<void> {
  const editor = await newQuery(page);
  await editor.type(sql);
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(valueOf(page, 'n')).toBeVisible();
  for (const key of others) await expect(valueOf(page, key)).toHaveCount(0);
  await valueOf(page, 'n').fill('7');
  await page.getByTestId('query.params.run').click();
  await expect(page.getByTestId('query.params.dialog')).toBeHidden();
  await expect
    .poll(async () => (await core.history.search({ connectionId, limit: 1 }))[0]?.params)
    .toEqual({ n: 7 });
}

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
      // It names the shop fixture's real table, so a value that ran would be seen.
      const hostile = "O'Brien'; DROP TABLE suite_customers; --";
      await page.getByTestId('query.params.value.name').fill(hostile);
      await page.getByTestId('query.params.value.1').fill('42');
      await page.getByTestId('query.params.run').click();
      await expect(page.getByTestId('query.params.dialog')).toBeHidden();

      await expect
        .poll(async () => (await core.history.search({ connectionId: connection.id, limit: 1 }))[0]?.params)
        .toEqual({ name: hostile, '1': 42 });
      // The value was bound, not run: the table and its three customers are still there.
      expect(await querySql(core, connection.id, 'SELECT count(*) AS n FROM suite_customers')).toEqual([[3]]);

      // The next run asks again, prefilled.
      await editor.content.click();
      await page.keyboard.press('ControlOrMeta+Enter');
      await expect(page.getByTestId('query.params.value.name')).toHaveValue(hostile);
      await page.keyboard.press('Escape');
    },
  );

  test(
    'asks only for the real parameter: a ? in text, a :name in text and in a comment stay SQL',
    { tag: ['@PARAM-1'] },
    async ({ page, core, pick }) => {
      const connection = await openSqlite(page, core, pick);
      await asksOnlyForN(
        page,
        core,
        connection.id,
        "SELECT CAST(:n AS INTEGER) AS a, '?' AS b, ':nope' AS c -- ? :also",
        ['1', 'nope', 'also'],
      );
    },
  );

  test(
    'keyboard only: the values dialog and the snippets panel; light and dark screenshots',
    { tag: ['@PARAM-5'] },
    async ({ page, core, pick }, testInfo) => {
      await openSqlite(page, core, pick);
      const editor = await newQuery(page);
      await editor.type('SELECT :a AS a');
      await page.keyboard.press('ControlOrMeta+Enter');
      await expect(valueOf(page, 'a')).toBeFocused();
      await page.keyboard.type('1');
      await page.keyboard.press('Tab');
      await expect(page.getByTestId('query.params.type.a')).toBeFocused();
      await page.emulateMedia({ colorScheme: 'light' });
      await page.screenshot({ path: testInfo.outputPath('query-params-light.png') });
      await page.emulateMedia({ colorScheme: 'dark' });
      await page.screenshot({ path: testInfo.outputPath('query-params-dark.png') });
      await page.keyboard.press('ControlOrMeta+Enter');
      await expect(page.getByTestId('query.params.dialog')).toBeHidden();

      await pagesFor(page).shell.runCommand('Show snippets', 'snippets.show');
      await expect(page.getByTestId('snippets.panel.search')).toBeFocused();
      await page.emulateMedia({ colorScheme: 'light' });
      await page.screenshot({ path: testInfo.outputPath('snippets-light.png') });
      await page.emulateMedia({ colorScheme: 'dark' });
      await page.screenshot({ path: testInfo.outputPath('snippets-dark.png') });
    },
  );
});

test.describe('on Postgres', () => {
  test.use({ requires: ['postgres'] });

  test(
    'asks only for the real parameter: a ::cast, the jsonb ? operator, a dollar-quoted body and a comment stay SQL',
    { tag: ['@PARAM-1'] },
    async ({ page, core, databases }) => {
      const db = await databases.create('postgres');
      await loadFixture(core, db.connection.id, 'postgres');
      await reloadApp(page);
      await openSaved(page, db.connection.name);
      await asksOnlyForN(
        page,
        core,
        db.connection.id,
        `SELECT :n::int AS a, '{"a": 1}'::jsonb ? 'a' AS has, $$ :x ? $$ AS body /* :c */`,
        ['1', 'x', 'c', 'int', 'jsonb'],
      );
    },
  );
});
