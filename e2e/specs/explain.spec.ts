import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { expect, reloadApp, test } from '../fixtures/app';
import { pagesFor } from '../pages';
import { saveConnection } from '../seed/connections';
import { loadFixture, querySql, runSql } from '../seed/fixtures';
import { newQuery, openSaved, openSqlite, stubFileDialogs, userFolder } from './helpers';

// WP 5.9 (Visual EXPLAIN) against the real core and drivers: ⌥⌘E shows the plan, the core's highlights reach the
// tree, Export writes the plan to the file the save dialog gave, and ANALYZE asks on a production connection and
// leaves the data as it was (the core rolls it back). WP 5.9 has no requirement IDs, so these carry no tags.

test.describe('on SQLite', () => {
  test.use({ requires: ['sqlite'] });

  test('explains a full scan with its highlight, and exports the plan as JSON', async ({
    page,
    app,
    core,
    pick,
  }) => {
    const connection = await openSqlite(page, core, pick);
    // Large enough for the full-scan highlight (10,000 rows).
    await runSql(
      core,
      connection.id,
      `CREATE TABLE suite_big (id INTEGER PRIMARY KEY, v TEXT NOT NULL);
       WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 12000)
       INSERT INTO suite_big (id, v) SELECT i, 'v' || i FROM n`,
    );
    const { plan } = pagesFor(page);
    const editor = await newQuery(page);
    await editor.type("SELECT * FROM suite_big WHERE v = 'v42'");
    await page.keyboard.press('ControlOrMeta+Alt+E');
    await plan.shown();
    const scan = plan.row('suite_big').filter({ hasText: /SCAN/ });
    await expect(scan).toBeVisible();
    await expect(plan.highlight(scan, 'seqScanLarge')).toBeVisible();
    await expect(plan.summary).toContainText('Estimated, without running it');

    const file = path.join(userFolder(), 'plan.json');
    await stubFileDialogs(app, { save: file });
    await plan.exportJson();
    await expect.poll(() => existsSync(file)).toBe(true);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ engine: 'sqlite', analyzed: false });
  });
});

test.describe('on Postgres', () => {
  test.use({ requires: ['postgres'] });

  test('ANALYZE of a DELETE on a production connection asks, and the row is still there afterwards', async ({
    page,
    core,
    databases,
  }) => {
    const db = await databases.create('postgres');
    await loadFixture(core, db.connection.id, 'postgres');
    const {
      order: _order,
      storedSecrets: _secrets,
      createdAt: _created,
      updatedAt: _updated,
      lastUsedAt: _used,
      ...draft
    } = await core.connections.get({ id: db.connection.id });
    void [_order, _secrets, _created, _updated, _used];
    await saveConnection(core, { ...draft, environment: 'production' });
    await reloadApp(page);
    await openSaved(page, db.connection.name);

    const { plan, reviewSql } = pagesFor(page);
    const editor = await newQuery(page);
    await editor.type('DELETE FROM suite_orders WHERE id = 1');
    await page.keyboard.press('ControlOrMeta+Alt+E');
    // Planning a write runs nothing, so it asks nothing.
    await plan.shown();
    await expect(plan.summary).toContainText('Estimated, without running it');
    await expect(reviewSql.root).toHaveCount(0);

    await plan.analyze();
    await expect(reviewSql.root).toBeVisible();
    await expect(page.getByTestId('safety.confirm.note')).toContainText('EXPLAIN ANALYZE runs the statement');
    if (await reviewSql.typedName().isVisible()) await reviewSql.confirm(db.connection.name);
    else await reviewSql.confirm();
    await expect(plan.summary).toContainText('Analyzed');
    expect(await querySql(core, db.connection.id, 'SELECT id FROM suite_orders WHERE id = 1')).toEqual([[1]]);
  });
});
