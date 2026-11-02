import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';

import {
  MIGRATIONS,
  migrate,
  migrationsFrom,
  schemaVersion,
  type Migration,
} from '#core/store/sqlite/migrate';

const open: Database.Database[] = [];
afterEach(() => {
  for (const db of open.splice(0)) db.close();
});

function memoryDb(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  open.push(db);
  return db;
}

const tables = (db: Database.Database): string[] =>
  (
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as {
      name: string;
    }[]
  ).map((t) => t.name);

const applied = (db: Database.Database): number[] =>
  (db.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as { version: number }[]).map(
    (r) => r.version,
  );

describe('migrate', () => {
  it('migrates a fresh database to the latest version, creating every table and the FTS index', () => {
    const db = memoryDb();
    expect(migrate(db)).toEqual(MIGRATIONS.map((m) => m.version));
    expect(schemaVersion(db)).toBe(MIGRATIONS.at(-1)?.version);
    expect(tables(db)).toEqual(
      expect.arrayContaining([
        'connections',
        'connection_groups',
        'secrets',
        'known_hosts',
        'query_history',
        'query_history_fts',
        'saved_queries',
        'saved_query_folders',
        'workspaces',
        'drafts',
        'settings',
        'ui_state',
        'projects',
        'project_links',
        'servers',
        'server_secrets',
        'code_scratchpads',
        'code_runs',
        'egress_ledger',
        'program_approvals',
        'saved_path_grants',
        'saved_path_seed',
        'saved_path_seed_pending',
        'sql_file_grants',
        'plugin_installs',
        'plugin_registry_cache',
        'schema_migrations',
      ]),
    );
  });

  it('is idempotent: running it again applies nothing and changes nothing', () => {
    const db = memoryDb();
    migrate(db);
    const before = tables(db);
    expect(migrate(db)).toEqual([]);
    expect(tables(db)).toEqual(before);
    expect(applied(db)).toEqual(MIGRATIONS.map((m) => m.version));
  });

  it('migrates from every previous version to the latest', () => {
    for (let from = 0; from < MIGRATIONS.length; from++) {
      const db = memoryDb();
      migrate(db, MIGRATIONS.slice(0, from));
      expect(schemaVersion(db)).toBe(from === 0 ? 0 : MIGRATIONS[from - 1]?.version);
      migrate(db);
      expect(applied(db)).toEqual(MIGRATIONS.map((m) => m.version));
    }
  });

  it('rolls back a failing migration and leaves the previous version intact', () => {
    const db = memoryDb();
    migrate(db);
    const latest = schemaVersion(db);
    const broken: Migration = {
      version: latest + 1,
      name: 'broken',
      sql: 'CREATE TABLE half_done (id TEXT); INSERT INTO no_such_table VALUES (1);',
    };
    expect(() => migrate(db, [...MIGRATIONS, broken])).toThrow(/no_such_table/);
    expect(schemaVersion(db)).toBe(latest);
    expect(tables(db)).not.toContain('half_done');
  });

  it('refuses a database written by a newer version', () => {
    const db = memoryDb();
    migrate(db);
    db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(
      999,
      'future',
      new Date().toISOString(),
    );
    expect(() => migrate(db)).toThrow(/newer/);
  });

  it('orders migration files by their numeric prefix and rejects a file without one', () => {
    expect(
      migrationsFrom({ '../migrations/010-ten.sql': 'b', '../migrations/002-two.sql': 'a' }).map((m) => [
        m.version,
        m.name,
      ]),
    ).toEqual([
      [2, '002-two'],
      [10, '010-ten'],
    ]);
    expect(() => migrationsFrom({ '../migrations/initial.sql': '' })).toThrow(/Bad migration/);
  });
});
