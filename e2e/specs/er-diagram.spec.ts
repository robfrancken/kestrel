import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { expect, reloadApp, test } from '../fixtures/app';
import { pagesFor } from '../pages';
import { loadFixture, runSql } from '../seed/fixtures';
import { openSaved, openSqlite, stubFileDialogs, userFolder } from './helpers';

// WP 5.8 (ER diagrams) against the real core and drivers, in the built app. On SQLite: the diagram of a composite and
// a self-referencing key, laid out in the renderer's module worker (the packaged app's first renderer worker, plan
// §11: `data-layout-runner` says it didn't fall back), the composite key one edge with both columns. On Postgres: the
// fixture's foreign key, and Enter on a table opens its data. Written for the daily dev run.

test.describe('on SQLite', () => {
  test.use({ requires: ['sqlite'] });

  test(
    'lays the diagram out in the worker, a composite key one edge with both columns',
    { tag: ['@ERD-1', '@ERD-2'] },
    async ({ page, core, pick }) => {
      const connection = await openSqlite(page, core, pick);
      await runSql(
        core,
        connection.id,
        `CREATE TABLE er_parent (a INTEGER, b TEXT, PRIMARY KEY (a, b));
         CREATE TABLE er_child (id INTEGER PRIMARY KEY, pb TEXT, pa INTEGER, FOREIGN KEY (pa, pb) REFERENCES er_parent (a, b));
         CREATE TABLE er_tree (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES er_tree (id))`,
      );
      const { erDiagram } = pagesFor(page);
      await erDiagram.open();
      await expect(erDiagram.canvas).toHaveAttribute('data-layout-runner', 'worker');
      // SQLite keys have no names; the driver calls them `<table>_fk_<n>` (the diagram's own `fk_<n>` is for an empty one).
      await erDiagram.find('er_child');
      await expect(erDiagram.edge('er_child', 'er_child_fk_1')).toHaveCount(1);
      await expect(page.getByTestId('erDiagram.details.relation.er_child_fk_1')).toContainText(
        'er_parent (pa, pb)',
      );
      await erDiagram.find('er_tree');
      await expect(erDiagram.edge('er_tree', 'er_tree_fk_1')).toHaveCount(1);
    },
  );
});

test.describe('on SQLite, export', () => {
  test.use({ requires: ['sqlite'] });

  test(
    'writes the whole diagram as PNG and SVG to the file the save dialog gave',
    { tag: ['@ERD-3'] },
    async ({ page, app, core, pick }) => {
      const connection = await openSqlite(page, core, pick);
      await runSql(
        core,
        connection.id,
        `CREATE TABLE er_parent (id INTEGER PRIMARY KEY);
         CREATE TABLE er_child (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES er_parent (id))`,
      );
      const { erDiagram } = pagesFor(page);
      await erDiagram.open();

      const png = path.join(userFolder(), 'diagram.png');
      await stubFileDialogs(app, { save: png });
      await page.getByTestId('erDiagram.toolbar.more').click();
      await page.getByTestId('erDiagram.export.pngWhole').click();
      await expect.poll(() => existsSync(png)).toBe(true);
      expect([...readFileSync(png).subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

      const svg = path.join(userFolder(), 'diagram.svg');
      await stubFileDialogs(app, { save: svg });
      await page.getByTestId('erDiagram.toolbar.more').click();
      await page.getByTestId('erDiagram.export.svgWhole').click();
      await expect.poll(() => existsSync(svg)).toBe(true);
      const text = readFileSync(svg, 'utf8');
      expect(text.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
      expect(text).toContain('>er_child<');
      expect(text).not.toMatch(/<script|<foreignObject|href=/);
    },
  );
});

test.describe('on SQLite, positions and the cap', () => {
  test.use({ requires: ['sqlite'] });

  test(
    'a table moved from the keyboard is where it was left after the window reloads',
    { tag: ['@ERD-3'] },
    async ({ page, core, pick }) => {
      const connection = await openSqlite(page, core, pick, 'diagram');
      await runSql(
        core,
        connection.id,
        `CREATE TABLE er_a (id INTEGER PRIMARY KEY);
         CREATE TABLE er_b (id INTEGER PRIMARY KEY, a_id INTEGER REFERENCES er_a (id))`,
      );
      const { erDiagram } = pagesFor(page);
      await erDiagram.open();
      await erDiagram.find('er_b');
      const before = await erDiagram.node('er_b').getAttribute('transform');
      await page.keyboard.press('Shift+ArrowRight');
      await page.keyboard.press('Shift+ArrowDown');
      await expect(erDiagram.node('er_b')).not.toHaveAttribute('transform', before ?? '');
      const moved = await erDiagram.node('er_b').getAttribute('transform');
      // Saved 500 ms after the last move: wait until the core has it.
      const saved = (database: string) =>
        core.uiState
          .get({ key: `erDiagram.layout:${connection.id}:${database}.` })
          .then(({ value }) => value !== null);
      await expect.poll(async () => (await saved('main')) || (await saved(''))).toBe(true);
      // The window comes back with its connection and the diagram tab (APP-2), so there is no list to open it from.
      await reloadApp(page);
      await pagesFor(page).explorer.expectConnected('diagram');
      await erDiagram.open();
      await expect(erDiagram.node('er_b')).toHaveAttribute('transform', moved ?? '');
    },
  );

  test(
    'a 501-table schema opens on the picker, and a picked table shows its related tables',
    { tag: ['@ERD-5'] },
    async ({ page, core, pick }) => {
      const connection = await openSqlite(page, core, pick);
      const tables = Array.from({ length: 501 }, (_, i) =>
        i === 0
          ? 'CREATE TABLE t_000 (id INTEGER PRIMARY KEY)'
          : `CREATE TABLE t_${String(i).padStart(3, '0')} (id INTEGER PRIMARY KEY, p INTEGER REFERENCES t_${String(i - 1).padStart(3, '0')} (id))`,
      );
      await runSql(core, connection.id, `${tables.join(';\n')};`);
      await pagesFor(page).shell.runCommand('Show ER diagram', 'erDiagram.open');
      // The 501 tables, plus the shop fixture's suite_customers and suite_orders that openSqlite loads.
      await expect(page.getByTestId('erDiagram.picker')).toContainText('503 tables');
      await page.getByTestId('erDiagram.picker.search').fill('t_042');
      await page.getByTestId('erDiagram.picker.item.t_042').click();
      const { erDiagram } = pagesFor(page);
      await expect(erDiagram.root).toHaveAttribute('data-status', 'ready', { timeout: 30_000 });
      await expect(erDiagram.node('t_042')).toBeVisible();
      await expect(erDiagram.node('t_041')).toBeVisible();
      await expect(erDiagram.node('t_043')).toBeVisible();
      await expect(erDiagram.node('t_045')).toHaveCount(0);
    },
  );
});

test.describe('on Postgres', () => {
  test.use({ requires: ['postgres'] });

  test(
    'draws the fixture’s key, and Enter on a table opens its data',
    { tag: ['@ERD-2', '@ERD-4'] },
    async ({ page, core, databases }) => {
      const db = await databases.create('postgres');
      await loadFixture(core, db.connection.id, 'postgres');
      await reloadApp(page);
      await openSaved(page, db.connection.name);
      const { erDiagram } = pagesFor(page);
      await erDiagram.open();
      await expect(erDiagram.canvas).toHaveAttribute('data-layout-runner', 'worker');
      await erDiagram.find('suite_orders');
      await expect(page.getByTestId('erDiagram.details')).toContainText('suite_customers');
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('tableBrowser.tab').filter({ visible: true })).toBeVisible();
    },
  );
});
