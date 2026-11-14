import {
  suiteError,
  type ColumnDef,
  type FkAction,
  type ForeignKeyDef,
  type IndexDef,
  type ObjectRef,
  type TableStructure,
  type UniqueDef,
} from '@suite/contracts';

import type { QueryRow } from '../worker/protocol';
import { checksOf } from './checks';
import { LISTED, objectRef, storedObject } from './objects';
import { int, text, type Run } from './run';
import { parseIndexSql, parseTableSql, triggerShape, viewDefinition, type TableSqlFacts } from './table-sql';

// TableStructure for a table or view (WP 1.3 item 7): columns from table_xinfo, keys and indexes from index_list
// and index_xinfo, foreign keys from foreign_key_list, and what the pragmas don't say from the stored SQL.
// `table()` asks the pragmas about one table; `tables()` (WP 5.12) joins them to sqlite_schema, one query per part
// for the whole database. Both build each structure from the same rows with the functions below.

const ACTIONS: Record<string, FkAction> = {
  'NO ACTION': 'noAction',
  RESTRICT: 'restrict',
  CASCADE: 'cascade',
  'SET NULL': 'setNull',
  'SET DEFAULT': 'setDefault',
};

/** `VARCHAR(100)` → varchar, 100; `DECIMAL(10,2)` → decimal, 10, 2. */
export function typeParts(dataType: string): {
  baseType: string;
  length: number | null;
  precision: number | null;
  scale: number | null;
} {
  const match = /^([^(]*)\(\s*(\d+)\s*(?:,\s*(\d+)\s*)?\)/.exec(dataType);
  const baseType = (match?.[1] ?? dataType).trim().toLowerCase();
  if (!match) return { baseType, length: null, precision: null, scale: null };
  const first = Number(match[2]);
  if (match[3] !== undefined) return { baseType, length: null, precision: first, scale: Number(match[3]) };
  return /char|text|clob|binary|blob/.test(baseType)
    ? { baseType, length: first, precision: null, scale: null }
    : { baseType, length: null, precision: first, scale: null };
}

/** A table's or view's rows, as the pragmas give them; `keys` holds each index's key columns, by index name. */
interface TableRows {
  type: string;
  sql: string;
  /** pragma_table_list's row; none for a view. */
  shape: QueryRow | undefined;
  columns: QueryRow[];
  foreignKeys: ForeignKeyDef[];
  indexes: QueryRow[];
  keys: Map<string, QueryRow[]>;
  referencedBy: TableStructure['referencedBy'];
  triggers: QueryRow[];
}

const FOREIGN_KEY_COLUMNS =
  'f.id, f.seq, f."table" AS parent, f."from" AS child, f."to" AS target, f.on_update, f.on_delete';
const INDEX_COLUMNS = 'l.name, l."unique" AS is_unique, l.origin, l.partial, x.sql';
const KEY_COLUMNS = 'k.cid, k.name, k."desc" AS descending';
const XINFO_COLUMNS = 'c.cid, c.name, c.type, c."notnull" AS not_null, c.dflt_value, c.pk, c.hidden';
/** One table's or view's columns. */
const COLUMNS_OF_ONE = `SELECT ${XINFO_COLUMNS} FROM pragma_table_xinfo(?) c WHERE c.hidden <> 1 ORDER BY c.cid`;

/** `rows` grouped by `key`, in their order. */
function groupBy(rows: QueryRow[], key: (row: QueryRow) => string): Map<string, QueryRow[]> {
  const out = new Map<string, QueryRow[]>();
  for (const row of rows) {
    const group = out.get(key(row));
    if (group) group.push(row);
    else out.set(key(row), [row]);
  }
  return out;
}

/**
 * The foreign keys of `rows` (foreign_key_list's, `id DESC, seq` order) in definition order, named from the stored
 * SQL or numbered when unnamed. `primaryKeyOf` gives a parent's key, for `REFERENCES parent` without columns.
 */
async function foreignKeyDefs(
  table: string,
  facts: TableSqlFacts,
  rows: QueryRow[],
  primaryKeyOf: (parent: string) => Promise<string[]>,
): Promise<ForeignKeyDef[]> {
  const unused = [...facts.foreignKeyNames];
  const keys: ForeignKeyDef[] = [];
  for (const group of groupBy(rows, (row) => text(row['id'])).values()) {
    const first = group[0];
    if (!first) continue;
    const columns = group.map((row) => text(row['child']));
    const parent = text(first['parent']);
    const referencedColumns = group.some((row) => row['target'] === null)
      ? await primaryKeyOf(parent)
      : group.map((row) => text(row['target']));
    const named = unused.findIndex((fk) => fk.columns.join('\u0000') === columns.join('\u0000'));
    const name = named === -1 ? null : (unused.splice(named, 1)[0]?.name ?? null);
    keys.push({
      name: name ?? `${table}_fk_${keys.length + 1}`,
      columns,
      referencedSchema: null,
      referencedTable: parent,
      referencedColumns,
      onUpdate: ACTIONS[text(first['on_update'])] ?? 'noAction',
      onDelete: ACTIONS[text(first['on_delete'])] ?? 'noAction',
    });
  }
  return keys;
}

/** The table's foreign keys, read for it alone. */
async function foreignKeysOf(run: Run, table: string, facts: TableSqlFacts): Promise<ForeignKeyDef[]> {
  const rows = await run(
    `SELECT ${FOREIGN_KEY_COLUMNS} FROM pragma_foreign_key_list(?) f ORDER BY f.id DESC, f.seq`,
    [table],
  );
  return foreignKeyDefs(table, facts, rows, async (parent) =>
    (await run('SELECT name FROM pragma_table_info(?) WHERE pk > 0 ORDER BY pk', [parent])).map((row) =>
      text(row['name']),
    ),
  );
}

function indexDefs(
  facts: TableSqlFacts,
  list: QueryRow[],
  keysOf: Map<string, QueryRow[]>,
): { indexes: IndexDef[]; uniques: UniqueDef[] } {
  const indexes: IndexDef[] = [];
  const uniques: UniqueDef[] = [];
  for (const row of list) {
    const name = text(row['name']);
    const origin = text(row['origin']);
    if (origin === 'pk') continue;
    const keys = keysOf.get(name) ?? [];
    if (origin === 'u') {
      const columns = keys.map((key) => text(key['name']));
      const named = facts.uniqueNames.find((u) => u.columns.join('\u0000') === columns.join('\u0000'));
      uniques.push({ name: named?.name ?? name, columns });
      continue;
    }
    const parsed = parseIndexSql(text(row['sql']));
    indexes.push({
      name,
      columns: keys.map((key, i) =>
        // An expression key, or a column key with its own COLLATE: both are kept as written, so a rebuild keeps them.
        int(key['cid']) === -2 || /\bCOLLATE\b/i.test(parsed.items[i] ?? '')
          ? {
              name: null,
              expression: parsed.items[i] ?? null,
              order: int(key['descending']) ? 'desc' : 'asc',
            }
          : { name: text(key['name']), expression: null, order: int(key['descending']) ? 'desc' : 'asc' },
      ),
      unique: int(row['is_unique']) === 1,
      primary: false,
      method: null,
      where: int(row['partial']) === 1 ? parsed.where : null,
    });
  }
  return { indexes, uniques };
}

/** The primary key's columns, in key order, from table_xinfo rows. */
const primaryKeyColumns = (columns: QueryRow[]): string[] =>
  columns
    .filter((row) => int(row['pk']) > 0)
    .sort((a, b) => int(a['pk']) - int(b['pk']))
    .map((row) => text(row['name']));

/** The structure of a table or view from its rows; `info` is the database's facts, which the table's own join. */
function structureOf(ref: ObjectRef, rows: TableRows, info: Record<string, string>): TableStructure {
  const { name } = ref;
  const isView = rows.type === 'view';
  const facts = parseTableSql(isView ? '' : rows.sql);
  const withoutRowid = int(rows.shape?.['wr']) === 1;
  const raw = rows.columns;
  const pkColumns = primaryKeyColumns(raw);
  const rowidAlias = (row: (typeof raw)[number]) =>
    !withoutRowid &&
    pkColumns.length === 1 &&
    int(row['pk']) === 1 &&
    text(row['type']).toUpperCase() === 'INTEGER';
  const { foreignKeys } = rows;
  const columns: ColumnDef[] = raw.map((row, i) => {
    const column = text(row['name']);
    const dataType = text(row['type']);
    const sqlFacts = facts.columns.get(column);
    const singleFk = foreignKeys.find((fk) => fk.columns.length === 1 && fk.columns[0] === column);
    return {
      name: column,
      ordinal: i + 1,
      dataType,
      ...typeParts(dataType),
      nullable: int(row['not_null']) === 0 && !rowidAlias(row),
      default: row['dflt_value'] === null ? null : text(row['dflt_value']),
      autoIncrement: rowidAlias(row),
      identity: null,
      generated: sqlFacts?.generated ?? null,
      comment: sqlFacts?.comment ?? null,
      collation: sqlFacts?.collation ?? null,
      enumValues: null,
      isPrimaryKey: int(row['pk']) > 0,
      foreignKey: singleFk
        ? { schema: null, table: singleFk.referencedTable, column: singleFk.referencedColumns[0] ?? '' }
        : null,
    };
  });
  const { indexes, uniques } = isView
    ? { indexes: [], uniques: [] }
    : indexDefs(facts, rows.indexes, rows.keys);
  const tableInfo: Record<string, string> = { ...info };
  if (!isView) {
    tableInfo['Without rowid'] = withoutRowid ? 'yes' : 'no';
    tableInfo['Strict'] = int(rows.shape?.['strict']) === 1 ? 'yes' : 'no';
    tableInfo['Autoincrement'] = facts.autoincrement ? 'yes' : 'no';
  }
  return {
    ref: { ...ref, database: null, schema: null, kind: isView ? 'view' : 'table' },
    columns,
    primaryKey: pkColumns.length > 0 ? pkColumns : null,
    indexes,
    foreignKeys,
    referencedBy: rows.referencedBy,
    checks: isView ? [] : checksOf(name, rows.sql),
    uniques,
    triggers: rows.triggers.map((row) => {
      const definition = text(row['sql']);
      return { name: text(row['name']), ...triggerShape(definition), definition, enabled: true };
    }),
    comment: facts.comment,
    info: tableInfo,
    definition: isView ? viewDefinition(rows.sql) : null,
  };
}

async function referencedByOf(run: Run, table: string): Promise<TableStructure['referencedBy']> {
  const children = await run(
    'SELECT DISTINCT m.name, m.sql FROM sqlite_schema m JOIN pragma_foreign_key_list(m.name) f ' +
      'WHERE m.type = \'table\' AND f."table" = ? COLLATE NOCASE ORDER BY m.name',
    [table],
  );
  const refs: TableStructure['referencedBy'] = [];
  for (const child of children) {
    const name = text(child['name']);
    for (const fk of await foreignKeysOf(run, name, parseTableSql(text(child['sql']))))
      if (fk.referencedTable.toLowerCase() === table.toLowerCase())
        refs.push({ schema: null, table: name, name: fk.name, columns: fk.columns });
  }
  return refs;
}

/** The structure of a table or view; `info` is the database's facts, which the table's own are added to. */
export async function tableStructure(
  run: Run,
  ref: ObjectRef,
  info: Record<string, string>,
): Promise<TableStructure> {
  const stored = await storedObject(run, ref.name);
  if (!stored || (stored.type !== 'table' && stored.type !== 'view'))
    throw suiteError('NOT_FOUND', `No table or view named ${ref.name}`);
  const isView = stored.type === 'view';
  const facts = parseTableSql(isView ? '' : stored.sql);
  const [shape] = isView ? [] : await run('SELECT wr, strict FROM pragma_table_list(?)', [ref.name]);
  const columns = await run(COLUMNS_OF_ONE, [ref.name]);
  const foreignKeys = isView ? [] : await foreignKeysOf(run, ref.name, facts);
  const indexes = isView
    ? []
    : await run(
        `SELECT ${INDEX_COLUMNS} FROM pragma_index_list(?) l ` +
          "LEFT JOIN sqlite_schema x ON x.type = 'index' AND x.name = l.name ORDER BY l.name",
        [ref.name],
      );
  const keys = new Map<string, QueryRow[]>();
  for (const index of indexes)
    if (text(index['origin']) !== 'pk')
      keys.set(
        text(index['name']),
        await run(`SELECT ${KEY_COLUMNS} FROM pragma_index_xinfo(?) k WHERE k.key = 1 ORDER BY k.seqno`, [
          text(index['name']),
        ]),
      );
  const rows: TableRows = {
    type: stored.type,
    sql: stored.sql,
    shape,
    columns,
    foreignKeys,
    indexes,
    keys,
    referencedBy: isView ? [] : await referencedByOf(run, ref.name),
    triggers: await run(
      "SELECT name, sql FROM sqlite_schema WHERE type = 'trigger' AND tbl_name = ? ORDER BY name",
      [ref.name],
    ),
  };
  return structureOf(ref, rows, info);
}

/** The tables (or views) `m` objects() lists, joined to `pragmas`. */
const joined = (pragmas: string, type: 'table' | 'view' = 'table'): string =>
  `sqlite_schema m ${pragmas} WHERE m.type = '${type}' AND ${LISTED}`;

const columnsSql = (type: 'table' | 'view'): string =>
  `SELECT m.name AS tbl, ${XINFO_COLUMNS} FROM ${joined('JOIN pragma_table_xinfo(m.name) c', type)} ` +
  'AND c.hidden <> 1 ORDER BY m.name, c.cid';

/**
 * The views' columns, in one statement. A view whose table or column is gone fails that statement (`no such table`),
 * so then each view is read alone and the broken ones are left out of the result.
 */
async function viewColumns(run: Run, views: string[]): Promise<Map<string, QueryRow[]>> {
  if (views.length === 0) return new Map();
  try {
    return groupBy(await run(columnsSql('view')), (row) => text(row['tbl']));
  } catch {
    const out = new Map<string, QueryRow[]>();
    for (const view of views) {
      const rows = await run(COLUMNS_OF_ONE, [view]).catch(() => null);
      if (rows) out.set(view, rows);
    }
    return out;
  }
}

/**
 * Every table and view objects() lists (WP 5.12), in a fixed number of statements however many there are: each
 * pragma joined to sqlite_schema once.
 */
export async function tableStructures(run: Run, info: Record<string, string>): Promise<TableStructure[]> {
  const listed = await run(
    `SELECT m.type, m.name, m.sql FROM sqlite_schema m WHERE m.type IN ('table', 'view') AND ${LISTED} ORDER BY m.name`,
  );
  if (listed.length === 0) return [];
  const shapes = groupBy(
    await run("SELECT name, wr, strict FROM pragma_table_list() WHERE schema = 'main'"),
    (row) => text(row['name']),
  );
  const columns = groupBy(await run(columnsSql('table')), (row) => text(row['tbl']));
  const views = listed.filter((row) => text(row['type']) === 'view').map((row) => text(row['name']));
  for (const [view, rows] of await viewColumns(run, views)) columns.set(view, rows);
  // A view viewColumns() couldn't read is left out: table() fails for it too.
  const stored = listed.filter((row) => text(row['type']) === 'table' || columns.has(text(row['name'])));
  const fkRows = groupBy(
    await run(
      `SELECT m.name AS tbl, ${FOREIGN_KEY_COLUMNS} FROM ${joined('JOIN pragma_foreign_key_list(m.name) f')} ` +
        'ORDER BY m.name, f.id DESC, f.seq',
    ),
    (row) => text(row['tbl']),
  );
  const indexes = groupBy(
    await run(
      `SELECT m.name AS tbl, ${INDEX_COLUMNS} FROM ${joined("JOIN pragma_index_list(m.name) l LEFT JOIN sqlite_schema x ON x.type = 'index' AND x.name = l.name")} ` +
        'ORDER BY m.name, l.name',
    ),
    (row) => text(row['tbl']),
  );
  const keys = groupBy(
    await run(
      `SELECT l.name AS idx, ${KEY_COLUMNS} FROM ${joined('JOIN pragma_index_list(m.name) l JOIN pragma_index_xinfo(l.name) k')} ` +
        "AND l.origin <> 'pk' AND k.key = 1 ORDER BY l.name, k.seqno",
    ),
    (row) => text(row['idx']),
  );
  const triggers = groupBy(
    await run("SELECT tbl_name, name, sql FROM sqlite_schema WHERE type = 'trigger' ORDER BY name"),
    (row) => text(row['tbl_name']),
  );

  // A parent's key, as pragma_table_info finds it: by name, without case.
  const primaryKeys = new Map(
    [...columns].map(([table, rows]) => [table.toLowerCase(), primaryKeyColumns(rows)]),
  );
  const primaryKeyOf = (parent: string) => Promise.resolve(primaryKeys.get(parent.toLowerCase()) ?? []);
  const foreignKeys = new Map<string, ForeignKeyDef[]>();
  const referencedBy = new Map<string, TableStructure['referencedBy']>();
  for (const row of stored) {
    const name = text(row['name']);
    if (text(row['type']) !== 'table') continue;
    const keysOfTable = await foreignKeyDefs(
      name,
      parseTableSql(text(row['sql'])),
      fkRows.get(name) ?? [],
      primaryKeyOf,
    );
    foreignKeys.set(name, keysOfTable);
    for (const fk of keysOfTable) {
      const parent = fk.referencedTable.toLowerCase();
      const child = { schema: null, table: name, name: fk.name, columns: fk.columns };
      const children = referencedBy.get(parent);
      if (children) children.push(child);
      else referencedBy.set(parent, [child]);
    }
  }

  return stored.map((row) => {
    const name = text(row['name']);
    const isView = text(row['type']) === 'view';
    return structureOf(
      objectRef(name, isView ? 'view' : 'table'),
      {
        type: text(row['type']),
        sql: text(row['sql']),
        shape: shapes.get(name)?.[0],
        columns: columns.get(name) ?? [],
        foreignKeys: foreignKeys.get(name) ?? [],
        indexes: indexes.get(name) ?? [],
        keys,
        referencedBy: isView ? [] : (referencedBy.get(name.toLowerCase()) ?? []),
        triggers: triggers.get(name) ?? [],
      },
      info,
    );
  });
}
