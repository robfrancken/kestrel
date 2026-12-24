import type { ObjectRef, TableChange } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { sqliteDescriptor } from '../src';
import { createSqliteDialect } from '../src/dialect';
import { connectSqlite, type SqliteSession } from '../src/session';
import { params, seedFile, signal } from './support';

// Acceptance criterion 4: every change that needs SQLite's 12-step rebuild keeps the data, the indexes, the
// triggers and the dependent view, and leaves foreign_key_check clean.

const SCHEMA = `
CREATE TABLE teams (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
CREATE TABLE players ( /* Who plays */
  id INTEGER PRIMARY KEY,
  team_id INTEGER,
  name TEXT NOT NULL,
  score INTEGER DEFAULT 0 /* points */
);
CREATE TABLE audit (player_id INTEGER, note TEXT);
CREATE INDEX players_name ON players (name);
CREATE UNIQUE INDEX players_team_name ON players (team_id, name) WHERE team_id IS NOT NULL;
CREATE TRIGGER players_audit AFTER UPDATE ON players BEGIN
  INSERT INTO audit VALUES (NEW.id, 'updated');
END;
CREATE VIEW top_players AS SELECT name, score FROM players WHERE score > 5;
INSERT INTO teams VALUES (1, 'Reds'), (2, 'Blues');
INSERT INTO players VALUES (1, 1, 'Ann', 10), (2, 2, 'Bob', 3), (3, NULL, 'Cy', 7);
`;

const players: ObjectRef = { connectionId: '', database: null, schema: null, name: 'players', kind: 'table' };
const dialect = sqliteDescriptor.createDialect(null);

const sessions: SqliteSession[] = [];
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.close();
});

async function rows(session: SqliteSession, sql: string): Promise<unknown[][]> {
  const out: unknown[][] = [];
  await session.execute(sql, {
    signal: signal(),
    batchSize: 1000,
    onColumns: () => undefined,
    onRows: (batch) => Promise.resolve(void out.push(...batch)),
  });
  return out;
}

/** The rebuild's statements for `change` on players, in a database seeded with SCHEMA and `extra`. */
async function plan(
  change: TableChange,
  extra = '',
): Promise<{ session: SqliteSession; statements: string[] }> {
  const session = await connectSqlite(params({ file: seedFile(SCHEMA + extra) }), signal());
  sessions.push(session);
  const current = await session.introspector.table(players);
  return {
    session,
    statements: (await dialect.structure({ kind: 'alterTable', ref: players, changes: [change] }, current))
      .statements,
  };
}

/** Runs statements until one fails; returns that failure, or null when all ran. */
async function runUntilFailure(session: SqliteSession, statements: string[]): Promise<unknown> {
  for (const sql of statements) {
    const error = await rows(session, sql).then(
      () => null,
      (e: unknown) => e,
    );
    if (error) return error;
  }
  return null;
}

async function rebuild(change: TableChange, extra = ''): Promise<SqliteSession> {
  const session = await connectSqlite(params({ file: seedFile(SCHEMA + extra) }), signal());
  sessions.push(session);
  const current = await session.introspector.table(players);
  const { statements, transactional, warnings } = await dialect.structure(
    { kind: 'alterTable', ref: players, changes: [change] },
    current,
  );
  expect(transactional).toBe(false);
  expect(warnings.join(' ')).toMatch(/rebuild/i);
  for (const sql of statements) {
    const result = await rows(session, sql);
    if (sql.startsWith('PRAGMA foreign_key_check')) expect(result).toEqual([]);
  }
  return session;
}

async function expectPreserved(session: SqliteSession): Promise<void> {
  expect(await rows(session, 'SELECT id, team_id, name FROM players ORDER BY id')).toEqual([
    [1, 1, 'Ann'],
    [2, 2, 'Bob'],
    [3, null, 'Cy'],
  ]);
  const structure = await session.introspector.table(players);
  expect(structure.comment).toBe('Who plays');
  expect(structure.columns.find((c) => c.name === 'score')?.comment).toBe('points');
  expect(structure.indexes.map((i) => [i.name, i.where])).toEqual([
    ['players_name', null],
    ['players_team_name', 'team_id IS NOT NULL'],
  ]);
  expect(structure.triggers.map((t) => t.name)).toEqual(['players_audit']);
  expect(await rows(session, 'SELECT name FROM top_players ORDER BY name')).toEqual([['Ann'], ['Cy']]);
  // The trigger still fires on the rebuilt table.
  await rows(session, "UPDATE players SET name = 'Bo' WHERE id = 2");
  expect(await rows(session, 'SELECT player_id, note FROM audit')).toEqual([[2, 'updated']]);
  expect(await rows(session, 'PRAGMA foreign_key_check')).toEqual([]);
  expect(await rows(session, 'PRAGMA foreign_keys')).toEqual([[1]]);
  expect(await rows(session, 'PRAGMA integrity_check')).toEqual([['ok']]);
  expect(session.transactionState()).toBe('idle');
}

describe('table rebuild', () => {
  it('changes a column type', async () => {
    const session = await rebuild({
      kind: 'alterColumn',
      name: 'score',
      column: {
        name: 'score',
        dataType: 'REAL',
        nullable: true,
        default: { kind: 'literal', value: 0 },
        autoIncrement: false,
        comment: 'points',
        collation: null,
      },
    });
    await expectPreserved(session);
    const score = (await session.introspector.table(players)).columns.find((c) => c.name === 'score');
    expect(score?.dataType).toBe('REAL');
    expect(await rows(session, 'SELECT typeof(score) FROM players WHERE id = 1')).toEqual([['real']]);
  });

  it('adds a foreign key', async () => {
    const session = await rebuild({
      kind: 'addForeignKey',
      foreignKey: {
        name: 'players_team_fk',
        columns: ['team_id'],
        referencedSchema: null,
        referencedTable: 'teams',
        referencedColumns: ['id'],
        onUpdate: 'noAction',
        onDelete: 'setNull',
      },
    });
    await expectPreserved(session);
    expect((await session.introspector.table(players)).foreignKeys).toEqual([
      expect.objectContaining({ name: 'players_team_fk', referencedTable: 'teams', onDelete: 'setNull' }),
    ]);
    await expect(rows(session, 'INSERT INTO players (team_id, name) VALUES (99, "x")')).rejects.toMatchObject(
      {
        code: 'QUERY_ERROR',
      },
    );
  });

  it('drops the primary key', async () => {
    const session = await rebuild({ kind: 'setPrimaryKey', columns: null });
    await expectPreserved(session);
    expect((await session.introspector.table(players)).primaryKey).toBeNull();
  });

  it('adds a check constraint', async () => {
    const session = await rebuild({ kind: 'addCheck', name: 'score_positive', expression: 'score >= 0' });
    await expectPreserved(session);
    expect((await session.introspector.table(players)).checks).toEqual([
      { name: 'score_positive', expression: 'score >= 0' },
    ]);
    await expect(rows(session, 'UPDATE players SET score = -1')).rejects.toMatchObject({
      code: 'QUERY_ERROR',
    });
  });

  it('sets a comment', async () => {
    const session = await rebuild({ kind: 'setComment', comment: 'Plays for a team' });
    expect((await session.introspector.table(players)).comment).toBe('Plays for a team');
    expect(await rows(session, 'SELECT count(*) FROM players')).toEqual([[3]]);
  });

  it('renames and drops columns in one rebuild, carrying indexes over and dropping those of dropped columns', async () => {
    const session = await connectSqlite(params({ file: seedFile(SCHEMA) }), signal());
    sessions.push(session);
    const current = await session.introspector.table(players);
    const { statements } = await dialect.structure(
      {
        kind: 'alterTable',
        ref: players,
        changes: [
          { kind: 'dropColumn', name: 'team_id' },
          { kind: 'renameColumn', name: 'name', newName: 'full_name' },
          { kind: 'setComment', comment: null },
        ],
      },
      current,
    );
    for (const sql of statements) await rows(session, sql);
    const after = await session.introspector.table(players);
    expect(after.columns.map((c) => c.name)).toEqual(['id', 'full_name', 'score']);
    expect(after.indexes.map((i) => [i.name, i.columns.map((c) => c.name)])).toEqual([
      ['players_name', ['full_name']],
    ]);
    expect(after.comment).toBeNull();
    expect(await rows(session, 'SELECT id, full_name, score FROM players ORDER BY id')).toEqual([
      [1, 'Ann', 10],
      [2, 'Bob', 3],
      [3, 'Cy', 7],
    ]);
  });

  it('stops before COMMIT when the new table breaks a foreign key', async () => {
    const { session, statements } = await plan(
      {
        kind: 'addForeignKey',
        foreignKey: {
          name: 'players_team_fk',
          columns: ['team_id'],
          referencedSchema: null,
          referencedTable: 'teams',
          referencedColumns: ['id'],
          onUpdate: 'noAction',
          onDelete: 'noAction',
        },
      },
      "INSERT INTO players VALUES (4, 99, 'Orphan', 1);",
    );
    expect(await runUntilFailure(session, statements)).toMatchObject({ code: 'QUERY_ERROR' });
    expect(session.transactionState()).toBe('active');
    await rows(session, 'ROLLBACK');
    expect((await session.introspector.table(players)).foreignKeys).toEqual([]);
  });

  it('stops before COMMIT when another table loses the key it references', async () => {
    const { session, statements } = await plan(
      { kind: 'setPrimaryKey', columns: null },
      'CREATE TABLE awards (id INTEGER PRIMARY KEY, player_id INTEGER REFERENCES players (id));',
    );
    expect(await runUntilFailure(session, statements)).toMatchObject({ code: 'QUERY_ERROR' });
    await rows(session, 'ROLLBACK');
    expect((await session.introspector.table(players)).primaryKey).toEqual(['id']);
  });

  it('keeps an index key collation', async () => {
    const session = await rebuild(
      { kind: 'addCheck', name: null, expression: 'score >= 0' },
      'CREATE UNIQUE INDEX players_name_nocase ON players (name COLLATE NOCASE);',
    );
    await expect(rows(session, "INSERT INTO players (name) VALUES ('ANN')")).rejects.toMatchObject({
      code: 'QUERY_ERROR',
    });
  });

  it('keeps AUTOINCREMENT, so ids are never reused', async () => {
    const session = await connectSqlite(
      params({
        file: seedFile(
          'CREATE TABLE counters (id INTEGER PRIMARY KEY AUTOINCREMENT, v INTEGER); ' +
            'INSERT INTO counters (v) VALUES (1), (2); DELETE FROM counters WHERE id = 2;',
        ),
      }),
      signal(),
    );
    sessions.push(session);
    const ref = { ...players, name: 'counters' };
    const { statements } = await dialect.structure(
      { kind: 'alterTable', ref, changes: [{ kind: 'addCheck', name: null, expression: 'v > 0' }] },
      await session.introspector.table(ref),
    );
    for (const sql of statements) await rows(session, sql);
    await rows(session, 'INSERT INTO counters (v) VALUES (3)');
    expect(await rows(session, 'SELECT id FROM counters ORDER BY id')).toEqual([[1], [3]]);
  });
});

// WP 5.7: a libSQL server refuses PRAGMA legacy_alter_table, so its dialect rebuilds without it. Renaming the copy
// back then fails while a view, or another table's trigger, names the table: SQLite stops, and ROLLBACK undoes it.
describe('table rebuild without legacy_alter_table (libSQL servers)', () => {
  const libsql = createSqliteDialect({ legacyAlterTable: false });
  const toReal: TableChange = {
    kind: 'alterColumn',
    name: 'score',
    column: {
      name: 'score',
      dataType: 'REAL',
      nullable: true,
      default: { kind: 'literal', value: 0 },
      autoIncrement: false,
      comment: 'points',
      collation: null,
    },
  };
  const withoutView = SCHEMA.replace(/CREATE VIEW top_players[^;]*;/, '');

  async function planned(schema: string) {
    const session = await connectSqlite(params({ file: seedFile(schema) }), signal());
    sessions.push(session);
    const current = await session.introspector.table(players);
    return {
      session,
      ...(await libsql.structure({ kind: 'alterTable', ref: players, changes: [toReal] }, current)),
    };
  }

  it('sends no legacy_alter_table, and warns about views and other tables’ triggers', async () => {
    const { statements, warnings } = await planned(withoutView);
    expect(statements.some((sql) => /legacy_alter_table/i.test(sql))).toBe(false);
    const text = warnings.join(' ');
    expect(text).toMatch(/view or a trigger on another table/);
    // Without the legacy rename the server checks the whole schema.
    expect(text).toMatch(/any view or trigger in the database that no longer works/);
    // Hunt 8 F3: the app rolls a failed step back itself, so nothing is left for the user to undo.
    expect(text).not.toMatch(/run ROLLBACK/);
    // The SQLite driver's own dialect is unchanged.
    const current = await (await planned(withoutView)).session.introspector.table(players);
    const own = (await dialect.structure({ kind: 'alterTable', ref: players, changes: [toReal] }, current))
      .statements;
    expect(own.filter((sql) => /legacy_alter_table/i.test(sql))).toHaveLength(2);
  });

  it('applies when nothing else names the table, keeping rows, indexes and its own trigger', async () => {
    const { session, statements } = await planned(withoutView);
    expect(await runUntilFailure(session, statements)).toBeNull();
    expect(await rows(session, 'SELECT id, name, typeof(score) FROM players ORDER BY id')).toEqual([
      [1, 'Ann', 'real'],
      [2, 'Bob', 'real'],
      [3, 'Cy', 'real'],
    ]);
    const structure = await session.introspector.table(players);
    expect(structure.indexes.map((i) => i.name)).toEqual(['players_name', 'players_team_name']);
    expect(structure.triggers.map((t) => t.name)).toEqual(['players_audit']);
    expect(await rows(session, 'PRAGMA foreign_keys')).toEqual([[1]]);
    expect(session.transactionState()).toBe('idle');
  });

  it('stops while a view names the table, and ROLLBACK leaves it as it was', async () => {
    const { session, statements } = await planned(SCHEMA);
    expect(String(await runUntilFailure(session, statements))).toMatch(/error in view top_players/);
    await rows(session, 'ROLLBACK');
    expect(await rows(session, 'SELECT typeof(score) FROM players WHERE id = 1')).toEqual([['integer']]);
    expect(await rows(session, 'SELECT name FROM top_players ORDER BY name')).toEqual([['Ann'], ['Cy']]);
  });
});
