import { suiteError, type StructureOperation, type TableChange, type TableStructure } from '@suite/contracts';

import { columnSql, constantDefault, createIndexSql, createTableSql } from './ddl';
import { qualify, quoteIdentifier } from './quote';
import { rebuildStatements, rebuildWarning, renameCheckWarning } from './rebuild';

// `Dialect.structure` (spec 02 §7.5, WP 1.3 item 8): native ALTER TABLE for what SQLite allows (rename table,
// rename, add and drop column, plus CREATE/DROP INDEX), the 12-step rebuild for everything else.

export interface StructureResult {
  statements: string[];
  warnings: string[];
  transactional: boolean;
}

const DROP: Partial<Record<string, string>> = {
  table: 'TABLE',
  view: 'VIEW',
  index: 'INDEX',
  trigger: 'TRIGGER',
};

/** Whether `name` appears in `text` as a word (case-insensitively, quoted or not). */
const mentions = (text: string | null | undefined, name: string): boolean =>
  !!text &&
  new RegExp(`(^|[^\\w$])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\w$])`, 'i').test(text);

/** DROP COLUMN fails on keys, indexed columns, foreign keys and columns that expressions use (lang_altertable). */
function canDropNatively(current: TableStructure, name: string): boolean {
  if (current.primaryKey?.includes(name)) return false;
  if (current.indexes.some((i) => i.columns.some((c) => c.name === name || mentions(c.expression, name))))
    return false;
  if (current.uniques.some((u) => u.columns.includes(name))) return false;
  if (current.foreignKeys.some((fk) => fk.columns.includes(name))) return false;
  if (current.checks.some((c) => mentions(c.expression, name))) return false;
  if (current.columns.some((c) => mentions(c.generated?.expression, name))) return false;
  return !current.triggers.some((t) => mentions(t.definition, name));
}

/** The native statement for a change, or null when only a rebuild can make it. */
function nativeChange(current: TableStructure, change: TableChange): string | null {
  const table = qualify(current.ref);
  switch (change.kind) {
    case 'renameColumn':
      return `ALTER TABLE ${table} RENAME COLUMN ${quoteIdentifier(change.name)} TO ${quoteIdentifier(change.newName)}`;
    case 'addColumn': {
      const c = change.column;
      // ADD COLUMN can't add a key, a NOT NULL column without a default, or a non-constant default; and SQLite
      // splices only the definition into the stored SQL, so a comment would be lost.
      const ok =
        !c.autoIncrement &&
        c.comment === null &&
        (c.nullable || c.default.kind !== 'none') &&
        constantDefault(c.default);
      return ok ? `ALTER TABLE ${table} ADD COLUMN ${columnSql({ ...c, generated: null }, false)}` : null;
    }
    case 'dropColumn':
      return canDropNatively(current, change.name)
        ? `ALTER TABLE ${table} DROP COLUMN ${quoteIdentifier(change.name)}`
        : null;
    case 'addIndex':
      return createIndexSql(current.ref.name, change.index);
    case 'dropIndex':
      return `DROP INDEX ${quoteIdentifier(change.name)}`;
    default:
      return null;
  }
}

/**
 * A rename inside a rebuild only renames the column in the copy: the text of checks, generated and index
 * expressions, triggers and other tables' foreign keys would still use the old name. A native RENAME COLUMN rewrites
 * all of them, so when something uses the column the user is asked to rename it on its own first.
 */
function refuseRidingRename(current: TableStructure, change: TableChange): void {
  const from =
    change.kind === 'renameColumn' ? change.name : change.kind === 'alterColumn' ? change.name : null;
  const to =
    change.kind === 'renameColumn'
      ? change.newName
      : change.kind === 'alterColumn'
        ? change.column.name
        : null;
  if (from === null || from === to) return;
  const used =
    current.referencedBy.length > 0 ||
    current.checks.some((c) => mentions(c.expression, from)) ||
    current.columns.some((c) => mentions(c.generated?.expression, from)) ||
    current.indexes.some(
      (i) => mentions(i.where, from) || i.columns.some((c) => mentions(c.expression, from)),
    ) ||
    current.triggers.some((t) => mentions(t.definition, from));
  if (used)
    throw suiteError(
      'INVALID_INPUT',
      `Rename the column ${from} on its own first: this change rebuilds ${current.ref.name}, and a rebuild can't ` +
        'update the checks, expressions, triggers or foreign keys that use the old name',
    );
}

/** How the dialect may rebuild a table: libSQL servers refuse PRAGMA legacy_alter_table (WP 5.7). */
export interface RebuildOptions {
  legacyAlterTable: boolean;
}

function alterTable(
  current: TableStructure | null,
  changes: TableChange[],
  options: RebuildOptions,
): StructureResult {
  if (!current) throw suiteError('INVALID_INPUT', 'Changing a SQLite table needs its current structure');
  const native = changes.map((change) => nativeChange(current, change));
  if (native.every((sql): sql is string => sql !== null))
    return { statements: native, warnings: [], transactional: true };
  for (const change of changes) refuseRidingRename(current, change);
  return {
    statements: rebuildStatements(current, changes, options),
    warnings: [
      rebuildWarning(current.ref.name),
      ...(options.legacyAlterTable ? [] : [renameCheckWarning(current.ref.name)]),
    ],
    transactional: false,
  };
}

export function structure(
  op: StructureOperation,
  current: TableStructure | null,
  options: RebuildOptions = { legacyAlterTable: true },
): StructureResult {
  switch (op.kind) {
    case 'createTable': {
      const { table } = op;
      const model = {
        name: table.name,
        columns: table.columns.map((c) => ({ ...c, generated: null })),
        primaryKey: table.primaryKey && table.primaryKey.length > 0 ? table.primaryKey : null,
        foreignKeys: table.foreignKeys,
        checks: table.checks,
        uniques: table.uniques,
        indexes: table.indexes,
        comment: table.comment,
        withoutRowid: table.options['withoutRowid'] === 'true',
        strict: table.options['strict'] === 'true',
      };
      return {
        statements: [
          createTableSql(model),
          ...table.indexes.map((index) => createIndexSql(table.name, index)),
        ],
        warnings: [],
        transactional: true,
      };
    }
    case 'alterTable':
      return alterTable(current, op.changes, options);
    case 'dropObject': {
      const keyword = DROP[op.ref.kind];
      if (!keyword) throw suiteError('UNSUPPORTED', `SQLite has no ${op.ref.kind} objects to drop`);
      return {
        statements: [`DROP ${keyword} ${qualify(op.ref)}`],
        warnings: op.cascade ? ['SQLite has no CASCADE for DROP; dependent objects are not dropped.'] : [],
        transactional: true,
      };
    }
    case 'truncateTable':
      return {
        statements: [`DELETE FROM ${qualify(op.ref)}`],
        warnings: op.restartIdentity
          ? ['SQLite reuses row ids after a delete unless the table was created with AUTOINCREMENT.']
          : [],
        transactional: true,
      };
    case 'renameObject':
      if (op.ref.kind !== 'table') throw suiteError('UNSUPPORTED', `SQLite can't rename a ${op.ref.kind}`);
      return {
        statements: [`ALTER TABLE ${qualify(op.ref)} RENAME TO ${quoteIdentifier(op.newName)}`],
        warnings: [],
        transactional: true,
      };
    case 'createSchema':
      throw suiteError('UNSUPPORTED', 'SQLite has no schemas');
    case 'createDatabase':
      throw suiteError('UNSUPPORTED', 'A SQLite database is a file: open a new file to create one');
  }
}
