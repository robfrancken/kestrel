import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { brand } from '@suite/brand';
import { formatDeepLink } from '@suite/contracts';

import { expect, reloadApp, test } from '../fixtures/app';
import { reconnectingCoreClient } from '../fixtures/core-client';
import { pagesFor } from '../pages';
import { draft, saveConnection, sqliteConnection } from '../seed/connections';
import { loadFixture, runSql } from '../seed/fixtures';
import {
  closeApp,
  launchWith,
  openSaved,
  openSqlite,
  pathPicker,
  stubFileDialogs,
  userFolder,
} from './helpers';

// WP 5.12 (Schema diff) against the real core and the SQLite driver. Each database file starts from the same fixture;
// the source then moves ahead. Compare, save the script, apply it and compare again: nothing is left. On production a
// destructive change asks for the typed connection name, and a target that changed since the compare is refused. The
// database.compareSchemas link opens the tab pre-filled from two Project environments and compares nothing.

/** The source's lead: a table with a foreign key to another new table, a view on a view, and a new column. */
const AHEAD = `CREATE TABLE suite_notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL);
  CREATE TABLE suite_note_tags (id INTEGER PRIMARY KEY, note_id INTEGER NOT NULL REFERENCES suite_notes (id), tag TEXT);
  CREATE VIEW suite_v_bodies AS SELECT id, body FROM suite_notes;
  CREATE VIEW suite_a_short AS SELECT id FROM suite_v_bodies WHERE length(body) < 20;
  ALTER TABLE suite_customers ADD COLUMN phone TEXT`;

/** A SQLite connection whose file holds the fixture, then `sql`. */
async function seeded(
  core: Parameters<typeof saveConnection>[0],
  pick: Parameters<typeof sqliteConnection>[1],
  name: string,
  sql?: string,
) {
  const connection = await sqliteConnection(core, pick, { name });
  await loadFixture(core, connection.id, 'sqlite');
  if (sql) await runSql(core, connection.id, sql);
  return connection;
}

/**
 * A first run of the app in `appDir`: the Project `shop` (by its project file) with staging and production, each
 * linked to its own SQLite connection, and labs.projects on. Returns the two connections' ids.
 */
async function shopWithEnvironments(appDir: string): Promise<[string, string]> {
  const root = path.join(userFolder(), 'shop');
  const projectFile = path.join(root, `.${brand.executableName}`, 'project.json');
  mkdirSync(path.dirname(projectFile), { recursive: true });
  writeFileSync(
    projectFile,
    JSON.stringify({
      version: 1,
      name: 'shop',
      environments: [
        { key: 'staging', name: 'Staging', tag: 'staging' },
        { key: 'production', name: 'Production', tag: 'production' },
      ],
    }),
  );
  const first = await launchWith(appDir);
  try {
    const core = reconnectingCoreClient(first.page);
    const pick = pathPicker(first.app, first.page);
    const staging = await seeded(core, pick, 'shop-staging');
    const production = await seeded(core, pick, 'shop-live');
    await pick('project', [root]);
    const project = await core.projects.create({ rootPath: root });
    for (const [environmentKey, targetId] of [
      ['staging', staging.id],
      ['production', production.id],
    ] as const)
      await core.projects.link({
        projectId: project.id,
        environmentKey,
        applet: 'database',
        kind: 'connection',
        targetId,
      });
    await core.settings.set({ key: 'labs.projects', value: true });
    core.close();
    return [staging.id, production.id];
  } finally {
    await closeApp(first.app);
  }
}

test.describe('on SQLite', () => {
  test.use({ requires: ['sqlite'] });

  test(
    'compare two files, save the script in dependency order, apply it, and find no differences',
    { tag: ['@DIFF-1', '@DIFF-2', '@DIFF-6'] },
    async ({ page, app, core, pick }) => {
      const source = await seeded(core, pick, 'shop-next', AHEAD);
      await openSqlite(page, core, pick, 'shop');

      const { shell, schemaDiff, reviewSql } = pagesFor(page);
      await shell.runCommand('New schema comparison', 'schemaDiff.open');
      await expect(schemaDiff.tab).toBeVisible();
      await schemaDiff.pickSource(source.id);
      await schemaDiff.compare();
      await expect(schemaDiff.row('suite_notes')).toBeVisible();
      await expect(schemaDiff.row('suite_customers')).toBeVisible();
      await expect(schemaDiff.script).toContainText('CREATE TABLE');

      const file = path.join(userFolder(), 'schema-diff.sql');
      await stubFileDialogs(app, { save: file });
      await schemaDiff.saveScript();
      await expect.poll(() => existsSync(file)).toBe(true);
      const saved = readFileSync(file, 'utf8');
      expect(saved).toContain('phone');
      // Dependencies first, whatever the names' order: the referenced table, then the view a view reads. A new table is
      // generated with its name quoted; a new SQLite view is its source's SQL as written, unquoted here.
      const created = (kind: 'TABLE' | 'VIEW', name: string): number =>
        saved.search(new RegExp(`CREATE ${kind} "?${name}"?[\\s(]`));
      for (const [kind, name] of [
        ['TABLE', 'suite_notes'],
        ['TABLE', 'suite_note_tags'],
        ['VIEW', 'suite_v_bodies'],
        ['VIEW', 'suite_a_short'],
      ] as const)
        expect(created(kind, name), name).toBeGreaterThan(-1);
      expect(created('TABLE', 'suite_notes')).toBeLessThan(created('TABLE', 'suite_note_tags'));
      expect(created('VIEW', 'suite_v_bodies')).toBeLessThan(created('VIEW', 'suite_a_short'));

      await schemaDiff.selectAll();
      await schemaDiff.apply();
      // Nothing here loses data; the gate asks only where this connection's safe mode says so.
      const none = schemaDiff.summary.filter({ hasText: 'No differences' });
      await expect(reviewSql.root.or(none)).toBeVisible();
      if (await reviewSql.root.isVisible()) await reviewSql.confirm();
      await expect(schemaDiff.review).toBeHidden();
      await expect(none).toBeVisible();
    },
  );

  test(
    'on production a destructive change needs the typed name, and a changed target is refused',
    { tag: ['@DIFF-3'] },
    async ({ page, core, pick }) => {
      const source = await seeded(core, pick, 'shop-slim', 'ALTER TABLE suite_customers DROP COLUMN name');
      const target = await seeded(core, pick, 'shop-prod');
      await core.connections.close({ id: target.id });
      // Production's own safe mode: draft() turns it off, and at off the gate allows everything (spec 01 §4.5), so
      // nothing would ask for the typed name.
      await saveConnection(core, {
        ...draft('sqlite', { name: 'shop-prod', file: target.file }),
        environment: 'production',
        safeMode: 'default',
        id: target.id,
      });
      // The same file through a local connection, to change the target behind the tab's back.
      const backDoor = await sqliteConnection(core, pick, {
        name: 'shop-backdoor',
        file: target.file ?? undefined,
      });
      await reloadApp(page);
      await openSaved(page, 'shop-prod');

      const { shell, schemaDiff, reviewSql } = pagesFor(page);
      await shell.runCommand('New schema comparison', 'schemaDiff.open');
      await schemaDiff.pickSource(source.id);
      await schemaDiff.compare();
      await expect(schemaDiff.tree).toContainText('Destructive');

      await runSql(core, backDoor.id, 'CREATE INDEX suite_customers_by_name ON suite_customers (name)');
      await schemaDiff.selectAll();
      await schemaDiff.apply();
      await expect(page.getByTestId('schemaDiff.banner')).toContainText('changed since');
      await expect(reviewSql.root).toHaveCount(0);
      await page.getByTestId('schemaDiff.banner.compare').click();
      await expect(schemaDiff.tree).toContainText('Destructive');

      await schemaDiff.selectAll();
      await schemaDiff.apply();
      await expect(reviewSql.root).toBeVisible();
      await expect(reviewSql.confirmButton()).toBeDisabled();
      await reviewSql.confirm('shop-prod');
      await expect(schemaDiff.summary).toContainText('No differences');
    },
  );

  test(
    'the compareSchemas link opens the tab pre-filled from two environments and compares nothing',
    { tag: ['@DIFF-5'] },
    async ({ dataDir }) => {
      const appDir = path.join(dataDir, 'app');
      const [stagingId, productionId] = await shopWithEnvironments(appDir);

      const link = formatDeepLink(
        {
          commandId: 'database.compareSchemas',
          project: 'shop',
          payload: { environments: ['staging', 'production'] },
        },
        brand.executableName,
      );
      const { app, page } = await launchWith(appDir, { args: [link], welcome: false });
      try {
        const { links, schemaDiff } = pagesFor(page);
        await expect(links.root).toBeVisible();
        await links.open();
        await expect(schemaDiff.tab).toBeVisible();
        await expect(page.getByTestId('schemaDiff.source.connection')).toHaveValue(stagingId);
        await expect(page.getByTestId('schemaDiff.target.connection')).toHaveValue(productionId);
        // Nothing compared on arrival (suite principles §5.1).
        await expect(schemaDiff.summary).toHaveCount(0);
        await expect(page.getByTestId('schemaDiff.compare')).toBeEnabled();
      } finally {
        await closeApp(app);
      }
    },
  );
});

/** 500 tables; every tenth one a column short on the target. */
function manyTables(ahead: boolean): string {
  return Array.from({ length: 500 }, (_, i) => {
    const extra = ahead && i % 10 === 0 ? ', note VARCHAR(100)' : '';
    return `CREATE TABLE suite_t${i} (id INT PRIMARY KEY, name VARCHAR(100) NOT NULL, amount DECIMAL(10, 2)${extra})`;
  }).join(';\n');
}

for (const engine of ['postgres', 'mysql'] as const)
  test.describe(`on ${engine}`, () => {
    test.use({ requires: [engine] });

    test(
      'a 500-table comparison completes in under 10 s',
      { tag: ['@DIFF-4'] },
      async ({ page, core, databases }) => {
        const source = await databases.create(engine);
        const target = await databases.create(engine);
        await runSql(core, source.connection.id, manyTables(true), { timeoutMs: 300_000 });
        await runSql(core, target.connection.id, manyTables(false), { timeoutMs: 300_000 });
        await reloadApp(page);
        await openSaved(page, target.connection.name);

        const { shell, schemaDiff } = pagesFor(page);
        await shell.runCommand('New schema comparison', 'schemaDiff.open');
        await schemaDiff.pickSource(source.connection.id);
        const started = Date.now();
        await schemaDiff.compare({ timeout: 60_000 });
        expect(Date.now() - started).toBeLessThan(10_000);
        await expect(schemaDiff.row('suite_t0')).toBeVisible();
      },
    );
  });
