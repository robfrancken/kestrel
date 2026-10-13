import { suiteError } from '@suite/contracts';
import type Database from 'better-sqlite3';

import type {} from './raw';

// Versioned SQL migrations (spec 01 §4.6, WP 1.7). Each file in ../migrations runs once, in its own transaction, and
// is recorded in schema_migrations; a failing one rolls back and leaves the database at the previous version.

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

/** Turns `{ '../migrations/001-initial.sql': text }` into migrations, oldest first. */
export function migrationsFrom(files: Record<string, string>): Migration[] {
  return Object.entries(files)
    .map(([file, sql]) => {
      const name =
        file
          .split('/')
          .pop()
          ?.replace(/\.sql$/, '') ?? file;
      const version = Number(/^(\d+)-/.exec(name)?.[1]);
      if (!Number.isInteger(version) || version < 1)
        throw suiteError('INTERNAL', `Bad migration file name ${file}`);
      return { version, name, sql };
    })
    .sort((a, b) => a.version - b.version);
}

/** Every migration in ../migrations, oldest first. Add a new file for a change; never edit one that has shipped. */
export const MIGRATIONS: readonly Migration[] = migrationsFrom(
  import.meta.glob<string>('../migrations/*.sql', { eager: true, query: '?raw', import: 'default' }),
);

const createTable = `CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TEXT NOT NULL
) STRICT`;

/** The highest applied version; 0 for a fresh database. */
export function schemaVersion(db: Database.Database): number {
  db.exec(createTable);
  const row = db.prepare('SELECT max(version) AS version FROM schema_migrations').get() as {
    version: number | null;
  };
  return row.version ?? 0;
}

/** Applies the migrations the database hasn't had yet and returns their versions. */
export function migrate(db: Database.Database, migrations: readonly Migration[] = MIGRATIONS): number[] {
  const current = schemaVersion(db);
  const latest = migrations.at(-1)?.version ?? 0;
  if (current > latest) {
    throw suiteError(
      'INTERNAL',
      `The app database is at version ${current}, newer than this version of the app understands (${latest})`,
    );
  }
  const record = db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)');
  const applied: number[] = [];
  for (const migration of migrations) {
    if (migration.version <= current) continue;
    db.transaction(() => {
      db.exec(migration.sql);
      record.run(migration.version, migration.name, new Date().toISOString());
    })();
    applied.push(migration.version);
  }
  return applied;
}
