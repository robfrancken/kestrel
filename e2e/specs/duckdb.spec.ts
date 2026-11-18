import { copyFileSync, existsSync } from 'node:fs';
import path from 'node:path';

import type { ElectronApplication, Page } from '@playwright/test';

import { expect, test } from '../fixtures/app';
import { pagesFor } from '../pages';
import { closeApp, launchWith, newQuery, stubFileDialogs, userFolder } from './helpers';

// DuckDB (00 §4 DUCK-1…5, WP 5.4). DuckDB runs in the app's core, so these need no test environment: a CSV file the
// OS hands the app opens as a table, a statement that would write a file is refused, and a new database file is made
// from the form.

const FIXTURES = path.resolve(__dirname, '../../test/fixtures/duckdb');

test(
  'a CSV file the OS opens with the app opens as a table, and a COPY to a file is refused',
  { tag: ['@DUCK-2', '@DUCK-5'] },
  async ({ dataDir }) => {
    // Outside the app's folders, as a user's file is: main grants it because the OS opened it with the app.
    const file = path.join(userFolder(), 'people.csv');
    copyFileSync(path.join(FIXTURES, 'people.csv'), file);
    const { app, page } = await launchWith(path.join(dataDir, 'csv'), { args: [file] });
    try {
      const { explorer, grid, shell } = pagesFor(page);
      await explorer.expectConnected('people.csv');
      await explorer.open('people');
      await grid.waitForRows();
      expect(await grid.cellText(0, 'name')).toBe('Ann');
      expect(await grid.cellText(1, 'city')).toBe('Brussels, BE');
      expect(await grid.cellText(2, 'name')).toBe('Cleo');

      const copy = await newQuery(page);
      const out = path.join(userFolder(), 'copied.csv');
      await copy.type(`COPY people TO '${out}'`);
      await copy.run();
      await expect(shell.queryRunError()).toContainText(
        /DuckDB ATTACH, COPY, EXPORT, IMPORT, INSTALL and LOAD aren.t allowed/,
      );
      expect(existsSync(out)).toBe(false);
    } finally {
      await closeApp(app);
    }
  },
);

/** Makes a new DuckDB database file from the form, as the user does with New…, and connects to it. */
async function newDatabase(page: Page, app: ElectronApplication, name: string): Promise<string> {
  const { welcome, explorer } = pagesFor(page);
  const form = await welcome.newConnection();
  await form.engine('duckdb');
  await form.name(name);
  const file = path.join(userFolder(), `${name}.duckdb`);
  await stubFileDialogs(app, { save: file });
  await form.chooseFile('field.file', file, 'new');
  // New… names a file that isn't there yet: Test leaves it alone, and Save makes it (hunt 5, design call 9).
  await form.showAdvanced();
  await expect(form.field('options.create')).toHaveAttribute('aria-checked', 'true');
  await expect(await form.test()).toContainText("The file doesn't exist yet. Save creates it.");
  expect(existsSync(file)).toBe(false);
  await form.save();
  expect(existsSync(file)).toBe(true);
  await welcome.connect(name);
  await explorer.expectConnected(name);
  return file;
}

test(
  'a new DuckDB database file is made from the form, and a table created in it is listed',
  { tag: ['@DUCK-1'] },
  async ({ page, app }) => {
    const { explorer, shell } = pagesFor(page);
    const file = await newDatabase(page, app, 'analytics');
    expect(existsSync(file)).toBe(true);
    const create = await newQuery(page);
    await create.type('CREATE TABLE events AS SELECT i AS id, i * 2 AS twice FROM range(5) t(i)');
    await create.run();
    await shell.runCommand('Refresh', 'explorer.refresh');
    await expect(explorer.node('events')).toBeVisible();
  },
);

test(
  'nested values show as JSON, plans and analysed plans show, and a cancel ends a long query within a second',
  { tag: ['@DUCK-3', '@DUCK-4'] },
  async ({ page, app }) => {
    const { shell, plan } = pagesFor(page);
    await newDatabase(page, app, 'values');

    const nested = await newQuery(page);
    await nested.type("SELECT [1, 2] AS l, {'a': 1, 'b': 'x'} AS s, MAP {'k': 1} AS m");
    await nested.run();
    const results = shell.resultGrid();
    await expect.poll(() => results.cellText(0, 'l')).toMatch(/^\[1, ?2\]$/);
    await expect.poll(() => results.cellText(0, 's')).toMatch(/^\{"a": ?1, ?"b": ?"x"\}$/);
    await expect.poll(() => results.cellText(0, 'm')).toMatch(/^\{"k": ?1\}$/);

    const explained = await newQuery(page);
    await explained.type('SELECT count(*) FROM range(1000000) t(i) WHERE i % 7 = 0');
    await page.keyboard.press('ControlOrMeta+Alt+E');
    await plan.shown();
    await expect(plan.summary).toContainText('Estimated, without running it');
    await expect(plan.rows().first()).toBeVisible();
    await plan.analyze();
    await expect(plan.summary).not.toContainText('Estimated, without running it');
    await expect(plan.rows().first()).toBeVisible();

    // Far longer than the test: every thread busy until the cancel interrupts it.
    const long = await newQuery(page);
    await long.type('SELECT count(*) FROM range(30000000000) t(i) WHERE hash(i) % 7 = 0');
    await long.run();
    await expect(shell.queryProgress()).toBeVisible();
    const cancelled = Date.now();
    await page.keyboard.press('ControlOrMeta+.');
    await expect(shell.querySummary()).toContainText('Cancelled', { timeout: 5_000 });
    expect(Date.now() - cancelled).toBeLessThan(1_500);
  },
);
