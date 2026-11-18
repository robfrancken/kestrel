import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { expect, reloadApp, test } from '../fixtures/app';
import { pagesFor } from '../pages';
import { runSql } from '../seed/fixtures';
import { newQuery, openSaved, openSqlite, stubFileDialogs, userFolder } from './helpers';

// WP 5.15 (charts from results) against the real core and drivers, in the built app. On SQLite: a year of daily sales
// charted as the suggested line over its DATE column, every type drawn, the cursor and the data table from the
// keyboard, PNG and SVG written to the file the save dialog gave, and Save chart on a saved query, kept by a later save
// of its SQL and back when the query opens again. On Postgres: 1,000,000 generated rows thinned by the core, with the
// notice. Written for the daily dev run.

const SALES = `CREATE TABLE chart_sales (day DATE, region TEXT, amount REAL);
  INSERT INTO chart_sales
    WITH RECURSIVE g(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM g WHERE i < 1094)
    SELECT date('2026-01-01', '+' || (i / 3) || ' days'),
           CASE i % 3 WHEN 0 THEN 'north' WHEN 1 THEN 'south' ELSE 'west' END,
           (i % 97) * 1.5
    FROM g`;

test.describe('on SQLite', () => {
  test.use({ requires: ['sqlite'] });

  test(
    'suggests a line over the DATE column, draws every type, and works from the keyboard',
    { tag: ['@CHART-1', '@CHART-3', '@CHART-4'] },
    async ({ page, core, pick }) => {
      const connection = await openSqlite(page, core, pick);
      await runSql(core, connection.id, SALES);
      const { charts } = pagesFor(page);
      const editor = await newQuery(page);
      await editor.type('SELECT * FROM chart_sales');
      await editor.runAll();
      await charts.open();
      await expect(charts.plot).toHaveAttribute('data-type', 'line');
      await expect(charts.plot).toHaveAttribute('aria-label', /^Line chart of amount by day/);

      await charts.configure({ x: 'region', aggregate: 'sum', type: 'bar' });
      await charts.configure({ type: 'pie' });
      await charts.configure({ x: 'day', aggregate: 'none', type: 'area' });
      await charts.configure({ type: 'scatter' });
      await charts.configure({ type: 'line' });

      await charts.plot.focus();
      await page.keyboard.press('ArrowRight');
      await expect(charts.tooltip).toContainText('2026-01-01');
      await expect(page.getByTestId('charts.plot.announce')).toHaveText(/^2026-01-01: amount /);
      await page.keyboard.press('End');
      await expect(charts.tooltip).toContainText('2026-12-31');
      await charts.showData();
      await expect(page.getByTestId('charts.table.row.0')).toContainText('2026-01-01');
    },
  );

  test(
    'writes the chart as PNG and SVG to the file the save dialog gave',
    { tag: ['@CHART-4'] },
    async ({ page, app, core, pick }) => {
      const connection = await openSqlite(page, core, pick);
      await runSql(core, connection.id, SALES);
      const { charts } = pagesFor(page);
      const editor = await newQuery(page);
      await editor.type('SELECT * FROM chart_sales');
      await editor.runAll();
      await charts.open();
      await charts.configure({ x: 'region', aggregate: 'sum', type: 'bar' });

      const png = path.join(userFolder(), 'chart.png');
      await stubFileDialogs(app, { save: png });
      await charts.export('png');
      await expect.poll(() => existsSync(png)).toBe(true);
      // The PNG decodes, at twice the plot's size on screen.
      const decoded = await page.evaluate(async (data) => {
        const image = new Image();
        image.src = `data:image/png;base64,${data}`;
        await image.decode();
        return image.naturalWidth;
      }, readFileSync(png).toString('base64'));
      expect(decoded).toBe(Number(await charts.plot.getAttribute('width')) * 2);

      const svg = path.join(userFolder(), 'chart.svg');
      await stubFileDialogs(app, { save: svg });
      await charts.export('svg');
      await expect.poll(() => existsSync(svg)).toBe(true);
      const text = readFileSync(svg, 'utf8');
      expect(text.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
      expect(text).toContain('<title>Bar chart of sum of amount by region</title>');
      expect(text).toContain('>north<');
      expect(text).not.toMatch(/<script|<foreignObject|href=/);
    },
  );

  test(
    'saves the chart with its saved query, keeps it through a save of the SQL, and draws it when the query opens again',
    { tag: ['@CHART-5'] },
    async ({ page, core, pick }) => {
      const connection = await openSqlite(page, core, pick);
      await runSql(core, connection.id, SALES);
      const { charts, shell } = pagesFor(page);
      const editor = await newQuery(page);
      await editor.type('SELECT * FROM chart_sales');
      await editor.runAll();
      await charts.open();
      await charts.configure({ x: 'region', aggregate: 'sum', type: 'bar' });
      await shell.saveQuery('Sales by region');
      await charts.save();

      // A save of the SQL alone keeps the saved chart. A space goes at the end: editor.type() replaces the text.
      await editor.focus();
      await page.keyboard.press('ControlOrMeta+End');
      await page.keyboard.type(' ');
      await page.keyboard.press('ControlOrMeta+S');
      const saved = async () =>
        (await core.savedQueries.list()).queries.find((q) => q.name === 'Sales by region');
      await expect.poll(async () => (await saved())?.sql).toBe('SELECT * FROM chart_sales ');
      expect((await saved())?.meta?.chart).toEqual({
        type: 'bar',
        x: 'region',
        series: [{ column: 'amount', aggregate: 'sum' }],
      });

      await shell.openSavedQueries();
      await shell.savedItem('Sales by region').dblclick();
      await shell.queryEditor().content.waitFor();
      await shell.queryEditor().runAll();
      await charts.open();
      await expect(charts.plot).toHaveAttribute('data-type', 'bar');
    },
  );
});

test.describe('on Postgres', () => {
  test.use({ requires: ['postgres'] });

  test(
    'thins 1,000,000 rows in the core, with the notice',
    { tag: ['@CHART-2'] },
    async ({ page, databases }) => {
      const db = await databases.create('postgres');
      await reloadApp(page);
      await openSaved(page, db.connection.name);
      const { charts } = pagesFor(page);
      const editor = await newQuery(page);
      await editor.type(
        "SELECT g AS n, timestamp '2026-01-01' + g * interval '1 second' AS ts FROM generate_series(1, 1000000) g",
      );
      await editor.runAll();
      const started = Date.now();
      await charts.open(120_000);
      console.info(`1,000,000 rows charted in ${Date.now() - started} ms`);
      await expect(charts.plot).toHaveAttribute('data-type', 'line');
      await expect(charts.notice('minMax')).toContainText('Showing 50,000 of 1,000,000 points');
    },
  );
});
