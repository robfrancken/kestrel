import { suiteError, type IndexDefinition, type TableChange, type TableStructure } from '@suite/contracts';

import { createIndexSql, createTableSql, indexName, type ModelColumn, type TableModel } from './ddl';
import { quoteIdentifier } from './quote';

const FK_CHECK = quoteIdentifier('suite_foreign_key_check');

// The table rebuild of sqlite.org/lang_altertable.html#otheralter (WP 1.3 item 8), for every change ALTER TABLE
// can't make. The statements manage their own transaction, and PRAGMA foreign_keys can't change inside one, so a
// rebuild is never wrapped in another (`transactional: false`). When a step fails, the core's runScript rolls the
// transaction back and still runs the statements after its COMMIT, which turn foreign keys back on (hunt 8 F3).

/** A column of the new table, and the old column its data comes from (null for a new column). */
interface RebuildColumn extends ModelColumn {
  from: string | null;
}

interface RebuildModel extends TableModel {
  columns: RebuildColumn[];
  triggers: string[];
}

/** The introspected structure as a model the changes can be applied to. */
export function modelOf(current: TableStructure): RebuildModel {
  return {
    name: current.ref.name,
    columns: current.columns.map((c) => ({
      name: c.name,
      dataType: c.dataType,
      nullable: c.nullable,
      default: c.default === null ? { kind: 'none' } : { kind: 'expression', sql: c.default },
      autoIncrement: c.autoIncrement,
      comment: c.comment,
      collation: c.collation,
      generated: c.generated,
      from: c.name,
    })),
    primaryKey: current.primaryKey,
    foreignKeys: current.foreignKeys.map((fk) => ({ ...fk, referencedSchema: null })),
    checks: current.checks.map((c) => ({ ...c })),
    uniques: current.uniques.map((u) => ({ ...u })),
    indexes: current.indexes.map((index): IndexDefinition => ({
      name: index.name,
      columns: index.columns.map((c) => ({
        ...(c.name !== null ? { name: c.name } : {}),
        ...(c.expression !== null ? { expression: c.expression } : {}),
        ...(c.order ? { order: c.order } : {}),
      })),
      unique: index.unique,
      ...(index.where !== null ? { where: index.where } : {}),
    })),
    comment: current.comment,
    withoutRowid: current.info['Without rowid'] === 'yes',
    autoincrement: current.info['Autoincrement'] === 'yes',
    strict: current.info['Strict'] === 'yes',
    triggers: current.triggers.map((t) => t.definition),
  };
}

const rename = (names: string[], from: string, to: string): string[] =>
  names.map((n) => (n === from ? to : n));

function renameColumn(model: RebuildModel, from: string, to: string): void {
  if (from === to) return;
  for (const column of model.columns) if (column.name === from) column.name = to;
  if (model.primaryKey) model.primaryKey = rename(model.primaryKey, from, to);
  for (const fk of model.foreignKeys) fk.columns = rename(fk.columns, from, to);
  for (const unique of model.uniques) unique.columns = rename(unique.columns, from, to);
  for (const index of model.indexes)
    index.columns = index.columns.map((c) => (c.name === from ? { ...c, name: to } : c));
}

function dropColumn(model: RebuildModel, name: string): void {
  model.columns = model.columns.filter((c) => c.name !== name);
  if (model.primaryKey) {
    const rest = model.primaryKey.filter((n) => n !== name);
    model.primaryKey = rest.length > 0 ? rest : null;
  }
  model.foreignKeys = model.foreignKeys.filter((fk) => !fk.columns.includes(name));
  model.uniques = model.uniques.filter((u) => !u.columns.includes(name));
  model.indexes = model.indexes.filter((i) => !i.columns.some((c) => c.name === name));
}

const byName = <T extends { name: string | null }>(items: T[], name: string, what: string): T[] => {
  if (!items.some((item) => item.name === name)) throw suiteError('NOT_FOUND', `No ${what} named ${name}`);
  return items.filter((item) => item.name !== name);
};

/** Applies one change to the model. */
export function applyChange(model: RebuildModel, change: TableChange): void {
  switch (change.kind) {
    case 'addColumn':
      model.columns.push({ ...change.column, generated: null, from: null });
      return;
    case 'alterColumn': {
      const column = model.columns.find((c) => c.name === change.name);
      if (!column) throw suiteError('NOT_FOUND', `No column named ${change.name}`);
      renameColumn(model, change.name, change.column.name);
      Object.assign(column, change.column);
      return;
    }
    case 'dropColumn':
      dropColumn(model, change.name);
      return;
    case 'renameColumn':
      renameColumn(model, change.name, change.newName);
      return;
    case 'addIndex':
      model.indexes.push(change.index);
      return;
    case 'dropIndex':
      model.indexes = byName(model.indexes, change.name, 'index');
      return;
    case 'addForeignKey':
      model.foreignKeys.push(change.foreignKey);
      return;
    case 'dropForeignKey':
      model.foreignKeys = byName(model.foreignKeys, change.name, 'foreign key');
      return;
    case 'addCheck':
      model.checks.push({ name: change.name, expression: change.expression });
      return;
    case 'dropCheck':
      model.checks = byName(model.checks, change.name, 'check constraint');
      return;
    case 'addUnique':
      model.uniques.push({ name: change.name, columns: change.columns });
      return;
    case 'dropUnique':
      model.uniques = byName(model.uniques, change.name, 'unique constraint');
      return;
    case 'setPrimaryKey':
      model.primaryKey = change.columns && change.columns.length > 0 ? change.columns : null;
      for (const column of model.columns)
        if (!model.primaryKey?.includes(column.name)) column.autoIncrement = false;
      return;
    case 'setComment':
      model.comment = change.comment;
      return;
  }
}

/**
 * The 12 steps, for `current` with `changes` applied. `legacyAlterTable: false` (libSQL servers, which refuse that
 * pragma; WP 5.7) leaves out PRAGMA legacy_alter_table: the rename back then fails while a view, or a trigger on
 * another table, names the table, and the transaction is rolled back.
 */
export function rebuildStatements(
  current: TableStructure,
  changes: TableChange[],
  options: { legacyAlterTable: boolean } = { legacyAlterTable: true },
): string[] {
  const model = modelOf(current);
  for (const change of changes) applyChange(model, change);
  const table = model.name;
  const temp = `new_${table}`;
  const copied = model.columns.filter((c) => c.from !== null && c.generated === null);
  const statements = ['PRAGMA foreign_keys = OFF', 'BEGIN', createTableSql(model, temp)];
  if (copied.length > 0)
    statements.push(
      `INSERT INTO ${quoteIdentifier(temp)} (${copied.map((c) => quoteIdentifier(c.name)).join(', ')}) ` +
        `SELECT ${copied.map((c) => quoteIdentifier(c.from ?? '')).join(', ')} FROM ${quoteIdentifier(table)}`,
    );
  if (model.autoincrement) {
    // DROP TABLE forgets the table's AUTOINCREMENT counter: carry it over, so ids stay never-reused.
    const name = (n: string) => `'${n.replaceAll("'", "''")}'`;
    statements.push(
      `DELETE FROM sqlite_sequence WHERE name = ${name(temp)}`,
      `INSERT INTO sqlite_sequence (name, seq) SELECT ${name(temp)}, seq FROM sqlite_sequence WHERE name = ${name(table)}`,
    );
  }
  statements.push(
    `DROP TABLE ${quoteIdentifier(table)}`,
    // Views that name the table stay as they are: the legacy rename neither checks nor rewrites them.
    ...(options.legacyAlterTable ? ['PRAGMA legacy_alter_table = ON'] : []),
    `ALTER TABLE ${quoteIdentifier(temp)} RENAME TO ${quoteIdentifier(table)}`,
    ...(options.legacyAlterTable ? ['PRAGMA legacy_alter_table = OFF'] : []),
    ...model.indexes.map((index) => createIndexSql(table, { ...index, name: indexName(table, index) })),
    ...model.triggers,
    // Step 8, made to stop the rebuild: a whole-database check (which also fails on a "foreign key mismatch")
    // whose count must be 0, or the INSERT fails its CHECK before COMMIT.
    `CREATE TEMP TABLE ${FK_CHECK} ("violations" INTEGER CHECK ("violations" = 0))`,
    `INSERT INTO temp.${FK_CHECK} SELECT count(*) FROM pragma_foreign_key_check`,
    `DROP TABLE temp.${FK_CHECK}`,
    'COMMIT',
    'PRAGMA foreign_keys = ON',
  );
  return statements;
}

/** The rebuild's extra warning without PRAGMA legacy_alter_table (libSQL servers). */
export const renameCheckWarning = (table: string): string =>
  `Renaming the copy back to ${table} checks the whole schema: if a view or a trigger on another table uses ` +
  `${table}, or any view or trigger in the database that no longer works exists, the server refuses that step. ` +
  'Drop it first, then create it again.';

export const rebuildWarning = (table: string): string =>
  `Rebuilds ${table}: SQLite's ALTER TABLE can't make this change, so the table is copied into a new one and ` +
  'its indexes and triggers are recreated (the 12-step procedure). It runs in its own transaction and stops ' +
  'before COMMIT if a foreign key would break. If a step fails, the transaction is rolled back and foreign key ' +
  'enforcement is turned back on, so the table stays as it was.';
