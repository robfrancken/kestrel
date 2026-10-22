import { readFileSync } from 'node:fs';
import path from 'node:path';

import { expect, test } from '../fixtures/app';
import { pagesFor } from '../pages';
import { newQuery, openSqlite, stubFileDialogs, userFolder } from './helpers';

// WP 5.13 (SNIP-1, SNIP-2) against the real core: a snippet made in the panel exports to a JSON file through main's
// save dialog, without ids or connections; deleted and imported back through the open dialog, it completes by its
// prefix in a query, and its tab stops take the table and the limit.

test.describe('on SQLite', () => {
  test.use({ requires: ['sqlite'] });

  test(
    'export a snippet, import it back, and complete it by its prefix with its tab stops',
    { tag: ['@SNIP-1', '@SNIP-2'] },
    async ({ page, app, core, pick }) => {
      await openSqlite(page, core, pick);
      const { shell, snippets } = pagesFor(page);
      await shell.runCommand('Show snippets', 'snippets.show');
      await expect(snippets.panel).toBeVisible();
      const body = 'SELECT * FROM ${1:table} LIMIT ${2:100}';
      await snippets.create({ name: 'Select all', prefix: 'selall', body });

      const file = path.join(userFolder(), 'team-snippets.json');
      await stubFileDialogs(app, { save: file });
      await snippets.exportListed();
      await expect(page.getByText('Exported 1 snippet.')).toBeVisible();
      expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
        version: 1,
        snippets: [{ name: 'Select all', prefix: 'selall', description: '', body }],
      });

      await snippets.remove('Select all');
      await stubFileDialogs(app, { open: [file] });
      await snippets.importFile('global');
      await expect(page.getByText('Imported 1 snippet.')).toBeVisible();
      await expect(snippets.item('Select all')).toBeVisible();

      const editor = await newQuery(page);
      await editor.type('selal');
      // Picked with the mouse: CodeMirror ignores Enter for 75 ms after the list changes (interactionDelay).
      await page.locator('.cm-tooltip-autocomplete li').filter({ hasText: 'selall' }).click();
      await page.keyboard.type('orders');
      await page.keyboard.press('Tab');
      await page.keyboard.type('5');
      await expect.poll(() => editor.text()).toBe('SELECT * FROM orders LIMIT 5');
    },
  );
});
