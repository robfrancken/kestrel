import {
  suiteError,
  type ColumnDef,
  type FkAction,
  type ForeignKeyDef,
  type IndexDef,
  type ObjectRef,
  type TableStructure,
  type TriggerDef,
  type UniqueDef,
} from '@suite/contracts';

import { checksOf } from './checks';
import { storedObject } from './objects';
import { int, text, type Run } from './run';
import { parseIndexSql, parseTableSql, triggerShape, viewDefinition, type TableSqlFacts } from './table-sql';

// TableStructure for a table or view (WP 1.3 item 7): columns from table_xinfo, keys and indexes from index_list
// and index_xinfo, foreign keys from foreign_key_list, and what the pragmas don't say from the stored SQL.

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

/** The table's foreign keys in definition order, named from the stored SQL or numbered when unnamed. */
export async function foreignKeysOf(run: Run, table: string, facts: TableSqlFacts): Promise<ForeignKeyDef[]> {
  const rows = await run(
    'SELECT id, seq, "table" AS parent, "from" AS child, "to" AS target, on_update, on_delete ' +
      'FROM pragma_foreign_key_list(?) ORDER BY id DESC, seq',
    [table],
  );
  const byId = new Map<number, typeof rows>();
  for (const row of rows) byId.set(int(row['id']), [...(byId.get(int(row['id'])) ?? []), row]);
  const unused = [...facts.foreignKeyNames];
  const keys: ForeignKeyDef[] = [];
  for (const group of byId.values()) {
    const first = group[0];
    if (!first) continue;
    const columns = group.map((row) => text(row['child']));
    const parent = text(first['parent']);
    let referencedColumns = group.map((row) => (row['target'] === null ? null : text(row['target'])));
    // `REFERENCES parent` without columns means the parent's primary key.
    if (referencedColumns.some((c) => c === null)) {
      const pk = await run('SELECT name FROM pragma_table_info(?) WHERE pk > 0 ORDER BY pk', [parent]);
      referencedColumns = pk.map((row) => text(row['name']));
    }
    const named = unused.findIndex((fk) => fk.columns.join('\u0000') === columns.join('\u0000'));
    const name = named === -1 ? null : (unused.splice(named, 1)[0]?.name ?? null);
    keys.push({
      name: name ?? `${table}_fk_${keys.length + 1}`,
      columns,
      referencedSchema: null,
      referencedTable: parent,
      referencedColumns: referencedColumns.map((c) => c ?? ''),
      onUpdate: ACTIONS[text(first['on_update'])] ?? 'noAction',
      onDelete: ACTIONS[text(first['on_delete'])] ?? 'noAction',
    });
  }
  return keys;
}

async function indexesOf(
  run: Run,
  table: string,
  facts: TableSqlFacts,
): Promise<{ indexes: IndexDef[]; uniques: UniqueDef[] }> {
  const indexes: IndexDef[] = [];
  const uniques: UniqueDef[] = [];
  const list = await run(
    'SELECT l.name, l."unique" AS is_unique, l.origin, l.partial, m.sql FROM pragma_index_list(?) l ' +
      "LEFT JOIN sqlite_schema m ON m.type = 'index' AND m.name = l.name ORDER BY l.name",
    [table],
  );
  for (const row of list) {
    const name = text(row['name']);
    const origin = text(row['origin']);
    if (origin === 'pk') continue;
    const keys = await run(
      'SELECT cid, name, "desc" AS descending FROM pragma_index_xinfo(?) WHERE key = 1 ORDER BY seqno',
      [name],
    );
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

async function triggersOf(run: Run, table: string): Promise<TriggerDef[]> {
  const rows = await run(
    "SELECT name, sql FROM sqlite_schema WHERE type = 'trigger' AND tbl_name = ? ORDER BY name",
    [table],
  );
  return rows.map((row) => {
    const definition = text(row['sql']);
    return { name: text(row['name']), ...triggerShape(definition), definition, enabled: true };
  });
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
  const withoutRowid = int(shape?.['wr']) === 1;
  const raw = await run(
    'SELECT cid, name, type, "notnull" AS not_null, dflt_value, pk, hidden FROM pragma_table_xinfo(?) ' +
      'WHERE hidden <> 1 ORDER BY cid',
    [ref.name],
  );
  const pkColumns = raw
    .filter((row) => int(row['pk']) > 0)
    .sort((a, b) => int(a['pk']) - int(b['pk']))
    .map((row) => text(row['name']));
  const rowidAlias = (row: (typeof raw)[number]) =>
    !withoutRowid &&
    pkColumns.length === 1 &&
    int(row['pk']) === 1 &&
    text(row['type']).toUpperCase() === 'INTEGER';
  const foreignKeys = isView ? [] : await foreignKeysOf(run, ref.name, facts);
  const columns: ColumnDef[] = raw.map((row, i) => {
    const name = text(row['name']);
    const dataType = text(row['type']);
    const sqlFacts = facts.columns.get(name);
    const singleFk = foreignKeys.find((fk) => fk.columns.length === 1 && fk.columns[0] === name);
    return {
      name,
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
  const { indexes, uniques } = isView ? { indexes: [], uniques: [] } : await indexesOf(run, ref.name, facts);
  const tableInfo: Record<string, string> = { ...info };
  if (!isView) {
    tableInfo['Without rowid'] = withoutRowid ? 'yes' : 'no';
    tableInfo['Strict'] = int(shape?.['strict']) === 1 ? 'yes' : 'no';
    tableInfo['Autoincrement'] = facts.autoincrement ? 'yes' : 'no';
  }
  return {
    ref: { ...ref, database: null, schema: null, kind: isView ? 'view' : 'table' },
    columns,
    primaryKey: pkColumns.length > 0 ? pkColumns : null,
    indexes,
    foreignKeys,
    referencedBy: isView ? [] : await referencedByOf(run, ref.name),
    checks: isView ? [] : checksOf(ref.name, stored.sql),
    uniques,
    triggers: await triggersOf(run, ref.name),
    comment: facts.comment,
    info: tableInfo,
    definition: isView ? viewDefinition(stored.sql) : null,
  };
}
