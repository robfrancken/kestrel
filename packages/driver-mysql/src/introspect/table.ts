import {
  suiteError,
  type CheckDef,
  type ColumnDef,
  type FkAction,
  type ForeignKeyDef,
  type IndexDef,
  type ObjectRef,
  type TableStructure,
  type TriggerDef,
  type UniqueDef,
} from '@suite/contracts';

import type { Flavor } from '../flavor';
import { lit, num, otherDatabase, queryText, refIn, str, type TextRow, type CatalogSession } from './catalog';
import { generatedOf, normalizeDefault, normalizeExpression, onUpdateOf, parseEnumValues } from './defaults';
import { TABLE_KINDS } from './objects';

// `table()` (WP 1.2 item 9) from information_schema, one query per part, each filtered on the table so the data
// dictionary can answer from its indexes. `tables()` (WP 5.12) sends the same queries filtered on the database only:
// each row names its table first, and the parts are grouped by it, so both build a table from the same rows.

/** What the part queries read: one table of a database, or (`table` null) every one. */
interface Target {
  database: string;
  table: string | null;
}

/** The filter on `target`, over the columns that name the database and the table. */
const filter = (target: Target, schemaColumn = 'TABLE_SCHEMA', tableColumn = 'TABLE_NAME'): string =>
  `${schemaColumn} = ${lit(target.database)}` +
  (target.table === null ? '' : ` AND ${tableColumn} = ${lit(target.table)}`);

/** Rows whose first cell is their table's name, grouped by it, without it, in their order. */
function byTable(rows: TextRow[]): Map<string, TextRow[]> {
  const out = new Map<string, TextRow[]>();
  for (const [table, ...row] of rows) {
    const list = out.get(str(table)) ?? [];
    list.push(row);
    out.set(str(table), list);
  }
  return out;
}

const FK_ACTIONS: Record<string, FkAction> = {
  CASCADE: 'cascade',
  'SET NULL': 'setNull',
  'SET DEFAULT': 'setDefault',
  RESTRICT: 'restrict',
  'NO ACTION': 'noAction',
};

const LENGTH_TYPES = new Set(['char', 'varchar', 'binary', 'varbinary']);
const PRECISION_TYPES = new Set(['decimal', 'numeric', 'float', 'double', 'real', 'bit']);
const TIME_TYPES = new Set(['time', 'datetime', 'timestamp']);

/** MariaDB's JSON is LONGTEXT plus an automatic CHECK (json_valid(`col`)) named after the column. */
const isJsonCheck = (column: string, check: CheckDef): boolean =>
  check.name === column && check.expression === `json_valid(\`${column.replace(/`/g, '``')}\`)`;

/** Each table's rows of `groups`, built by `build`. */
const mapGroups = <T>(
  groups: Map<string, TextRow[]>,
  build: (rows: TextRow[], table: string) => T,
): Map<string, T> => new Map([...groups].map(([table, rows]) => [table, build(rows, table)]));

interface Columns {
  columns: ColumnDef[];
  /** Column name → its ON UPDATE expression. */
  onUpdate: Record<string, string>;
}

async function readColumns(
  session: CatalogSession,
  flavor: Flavor,
  target: Target,
): Promise<Map<string, Columns>> {
  const rows = await queryText(
    session,
    'SELECT TABLE_NAME, COLUMN_NAME, ORDINAL_POSITION, COLUMN_DEFAULT, IS_NULLABLE, DATA_TYPE, ' +
      'CHARACTER_MAXIMUM_LENGTH, NUMERIC_PRECISION, NUMERIC_SCALE, DATETIME_PRECISION, COLLATION_NAME, COLUMN_TYPE, ' +
      `EXTRA, COLUMN_COMMENT, GENERATION_EXPRESSION FROM information_schema.COLUMNS WHERE ${filter(target)} ` +
      'ORDER BY ORDINAL_POSITION',
  );
  return mapGroups(byTable(rows), (table) => {
    const onUpdate: Record<string, string> = {};
    const columns = table.map((row: TextRow): ColumnDef => {
      const [name, ordinal, rawDefault, nullable, dataType, maxLength, precision, scale, timePrecision] = row;
      const [, , , , , , , , , collation, columnType, extra, comment, expression] = row;
      const base = str(dataType).toLowerCase();
      const generated = generatedOf(str(extra));
      const update = onUpdateOf(str(extra));
      if (update) onUpdate[str(name)] = update;
      return {
        name: str(name),
        ordinal: num(ordinal) ?? 0,
        dataType: str(columnType),
        baseType: base,
        length: LENGTH_TYPES.has(base) ? num(maxLength) : null,
        precision: PRECISION_TYPES.has(base)
          ? num(precision)
          : TIME_TYPES.has(base)
            ? num(timePrecision)
            : null,
        scale: PRECISION_TYPES.has(base) && base !== 'bit' ? num(scale) : null,
        nullable: nullable === 'YES',
        default: normalizeDefault(flavor, rawDefault ?? null, str(extra), base),
        autoIncrement: /\bauto_increment\b/i.test(str(extra)),
        identity: null,
        generated: generated
          ? { expression: normalizeExpression(flavor, str(expression)), stored: generated.stored }
          : null,
        comment: comment ? comment : null,
        collation: collation ?? null,
        enumValues: parseEnumValues(str(columnType)),
        isPrimaryKey: false,
        foreignKey: null,
      };
    });
    return { columns, onUpdate };
  });
}

async function readIndexes(
  session: CatalogSession,
  flavor: Flavor,
  target: Target,
): Promise<Map<string, IndexDef[]>> {
  const expression = flavor === 'mysql' ? 'EXPRESSION' : 'NULL';
  const rows = await queryText(
    session,
    `SELECT TABLE_NAME, INDEX_NAME, NON_UNIQUE, COLUMN_NAME, SUB_PART, COLLATION, INDEX_TYPE, ${expression} ` +
      `FROM information_schema.STATISTICS WHERE ${filter(target)} ORDER BY INDEX_NAME, SEQ_IN_INDEX`,
  );
  return mapGroups(byTable(rows), (table) => {
    const indexes = new Map<string, IndexDef>();
    for (const [name, nonUnique, column, subPart, collation, type, expr] of table) {
      const key = str(name);
      let index = indexes.get(key);
      if (!index) {
        index = {
          name: key,
          columns: [],
          unique: nonUnique === '0',
          primary: key === 'PRIMARY',
          method: type ?? null,
          where: null,
        };
        indexes.set(key, index);
      }
      const prefix = num(subPart);
      index.columns.push({
        name: column ?? null,
        expression:
          expr !== null && expr !== undefined
            ? normalizeExpression(flavor, expr)
            : prefix !== null && column !== null && column !== undefined
              ? `\`${column.replace(/`/g, '``')}\`(${prefix})`
              : null,
        order: collation === 'A' ? 'asc' : collation === 'D' ? 'desc' : null,
      });
    }
    return [...indexes.values()];
  });
}

async function readForeignKeys(session: CatalogSession, target: Target): Promise<Map<string, ForeignKeyDef[]>> {
  const { database } = target;
  // Two single-view queries joined here: MariaDB answers a join of these views by opening every table.
  const columns = await queryText(
    session,
    'SELECT TABLE_NAME, CONSTRAINT_NAME, COLUMN_NAME, REFERENCED_TABLE_SCHEMA, REFERENCED_TABLE_NAME, ' +
      `REFERENCED_COLUMN_NAME FROM information_schema.KEY_COLUMN_USAGE WHERE ${filter(target)} ` +
      'AND REFERENCED_TABLE_NAME IS NOT NULL ORDER BY CONSTRAINT_NAME, ORDINAL_POSITION',
  );
  if (columns.length === 0) return new Map();
  const rules = new Map(
    (
      await queryText(
        session,
        'SELECT TABLE_NAME, CONSTRAINT_NAME, UPDATE_RULE, DELETE_RULE FROM information_schema.REFERENTIAL_CONSTRAINTS ' +
          `WHERE ${filter(target, 'CONSTRAINT_SCHEMA')}`,
      )
    ).map(([table, name, onUpdate, onDelete]) => [
      `${str(table)}\0${str(name)}`,
      { onUpdate: str(onUpdate), onDelete: str(onDelete) },
    ]),
  );
  return mapGroups(byTable(columns), (rows, table) => {
    const keys = new Map<string, ForeignKeyDef>();
    for (const [name, column, refSchema, refTable, refColumn] of rows) {
      let key = keys.get(str(name));
      if (!key) {
        const rule = rules.get(`${table}\0${str(name)}`);
        key = {
          name: str(name),
          columns: [],
          referencedSchema: otherDatabase(database, refSchema ?? null),
          referencedTable: str(refTable),
          referencedColumns: [],
          onUpdate: FK_ACTIONS[rule?.onUpdate ?? ''] ?? 'noAction',
          onDelete: FK_ACTIONS[rule?.onDelete ?? ''] ?? 'noAction',
        };
        keys.set(key.name, key);
      }
      key.columns.push(str(column));
      key.referencedColumns.push(str(refColumn));
    }
    return [...keys.values()];
  });
}

type ReferencedBy = TableStructure['referencedBy'];

function groupReferences(database: string, rows: TextRow[]): ReferencedBy {
  const refs = new Map<string, ReferencedBy[number]>();
  for (const [schema, name, constraint, column] of rows) {
    const id = `${str(schema)}\0${str(name)}\0${str(constraint)}`;
    let ref = refs.get(id);
    if (!ref) {
      ref = {
        schema: otherDatabase(database, schema ?? null),
        table: str(name),
        name: str(constraint),
        columns: [],
      };
      refs.set(id, ref);
    }
    ref.columns.push(str(column));
  }
  return [...refs.values()];
}

/** Names InnoDB's own catalogs store unchanged (they use filename encoding, e.g. `$` → @0024). */
const PLAIN_NAME = /^[A-Za-z0-9_]+$/;

/** The incoming keys of each table, by its name. */
type ReferencesOf = (table: string) => ReferencedBy;

/**
 * MariaDB: information_schema finds incoming keys by opening every table, which takes seconds on 10,000 tables.
 * InnoDB's foreign-key catalog is indexed on the referenced name, so it is asked first. It is skipped (null) for
 * names that need decoding, without the PROCESS privilege, or when it lists a name it can't decode. InnoDB compares
 * names without case, so they are looked up that way.
 */
async function innodbReferencedBy(session: CatalogSession, target: Target): Promise<ReferencesOf | null> {
  const { database, table } = target;
  if (!PLAIN_NAME.test(database) || (table !== null && !PLAIN_NAME.test(table))) return null;
  // Two queries joined here: a join of the two views costs ten times as much.
  let keys: TextRow[];
  let columns: TextRow[];
  try {
    keys = await queryText(
      session,
      'SELECT REF_NAME, ID, FOR_NAME FROM information_schema.INNODB_SYS_FOREIGN WHERE ' +
        (table === null
          ? `SUBSTRING_INDEX(REF_NAME, '/', 1) = ${lit(database)}`
          : `REF_NAME = ${lit(`${database}/${table}`)}`) +
        ' ORDER BY FOR_NAME, ID',
    );
    if (keys.length === 0) return () => [];
    columns = await queryText(
      session,
      'SELECT ID, FOR_COL_NAME FROM information_schema.INNODB_SYS_FOREIGN_COLS ' +
        `WHERE ID IN (${keys.map(([, id]) => lit(str(id))).join(', ')}) ORDER BY ID, POS`,
    );
  } catch {
    return null;
  }
  const split = (value: string | null | undefined): [string, string] | null => {
    const parts = str(value).split('/');
    return parts.length === 2 && parts.every((p) => PLAIN_NAME.test(p)) ? (parts as [string, string]) : null;
  };
  const columnsOf = new Map<string, string[]>();
  for (const [id, column] of columns)
    columnsOf.set(str(id), [...(columnsOf.get(str(id)) ?? []), str(column)]);
  const decoded: TextRow[] = [];
  for (const [refName, id, forName] of keys) {
    const to = split(refName);
    const from = split(forName);
    const constraint = split(id);
    if (!to || !from || !constraint) return null;
    for (const column of columnsOf.get(str(id)) ?? [])
      decoded.push([to[1].toLowerCase(), from[0], from[1], constraint[1], column]);
  }
  const references = mapGroups(byTable(decoded), (rows) => groupReferences(database, rows));
  return (name) => references.get(name.toLowerCase()) ?? [];
}

async function readReferencedBy(
  session: CatalogSession,
  flavor: Flavor,
  target: Target,
): Promise<ReferencesOf> {
  const referenced = (schemaColumn: string) => filter(target, schemaColumn, 'REFERENCED_TABLE_NAME');
  if (flavor === 'mariadb') {
    const fast = await innodbReferencedBy(session, target);
    if (fast) return fast;
  } else {
    // MySQL's data dictionary finds incoming keys by referenced table quickly in REFERENTIAL_CONSTRAINTS, but not
    // in KEY_COLUMN_USAGE (~100 ms on 10,000 tables), so the columns are only read when there are any.
    const [any] = await queryText(
      session,
      'SELECT 1 FROM information_schema.REFERENTIAL_CONSTRAINTS ' +
        `WHERE ${referenced('UNIQUE_CONSTRAINT_SCHEMA')} LIMIT 1`,
    );
    if (!any) return () => [];
  }
  const rows = await queryText(
    session,
    'SELECT REFERENCED_TABLE_NAME, TABLE_SCHEMA, TABLE_NAME, CONSTRAINT_NAME, COLUMN_NAME ' +
      `FROM information_schema.KEY_COLUMN_USAGE WHERE ${referenced('REFERENCED_TABLE_SCHEMA')} ` +
      'ORDER BY TABLE_SCHEMA, TABLE_NAME, CONSTRAINT_NAME, ORDINAL_POSITION',
  );
  const references = mapGroups(byTable(rows), (table) => groupReferences(target.database, table));
  return (name) => references.get(name) ?? [];
}

async function readChecks(
  session: CatalogSession,
  flavor: Flavor,
  target: Target,
): Promise<Map<string, CheckDef[]>> {
  // MariaDB's CHECK_CONSTRAINTS has the table name (its check names are only unique per table); MySQL's doesn't,
  // so it is joined with TABLE_CONSTRAINTS, which MySQL's data dictionary answers quickly.
  const rows = await queryText(
    session,
    flavor === 'mariadb'
      ? 'SELECT TABLE_NAME, CONSTRAINT_NAME, CHECK_CLAUSE FROM information_schema.CHECK_CONSTRAINTS ' +
          `WHERE ${filter(target, 'CONSTRAINT_SCHEMA')} ORDER BY CONSTRAINT_NAME`
      : 'SELECT tc.TABLE_NAME, tc.CONSTRAINT_NAME, cc.CHECK_CLAUSE FROM information_schema.TABLE_CONSTRAINTS tc ' +
          'JOIN information_schema.CHECK_CONSTRAINTS cc ON cc.CONSTRAINT_SCHEMA = tc.CONSTRAINT_SCHEMA ' +
          `AND cc.CONSTRAINT_NAME = tc.CONSTRAINT_NAME WHERE ${filter(target, 'tc.TABLE_SCHEMA', 'tc.TABLE_NAME')} ` +
          `AND cc.CONSTRAINT_SCHEMA = ${lit(target.database)} ` +
          "AND tc.CONSTRAINT_TYPE = 'CHECK' ORDER BY tc.CONSTRAINT_NAME",
  );
  return mapGroups(byTable(rows), (table) =>
    table.map(([name, clause]) => ({ name: str(name), expression: normalizeExpression(flavor, str(clause)) })),
  );
}

async function readTriggers(session: CatalogSession, target: Target): Promise<Map<string, TriggerDef[]>> {
  const rows = await queryText(
    session,
    'SELECT EVENT_OBJECT_TABLE, TRIGGER_NAME, ACTION_TIMING, EVENT_MANIPULATION, ACTION_STATEMENT ' +
      `FROM information_schema.TRIGGERS WHERE ${filter(target, 'EVENT_OBJECT_SCHEMA', 'EVENT_OBJECT_TABLE')} ` +
      'ORDER BY ACTION_TIMING, EVENT_MANIPULATION, ACTION_ORDER, TRIGGER_NAME',
  );
  return mapGroups(byTable(rows), (table) =>
    table.map(([name, timing, event, statement]) => ({
      name: str(name),
      timing: str(timing),
      events: [str(event)],
      definition: str(statement),
      enabled: true,
    })),
  );
}

/** The cells of a TABLES row (after its TABLE_NAME) that go into `info`, by key. */
const INFO_COLUMNS: [string, number][] = [
  ['engine', 1],
  ['rowFormat', 2],
  ['collation', 3],
  ['autoIncrement', 4],
  ['dataLength', 5],
  ['indexLength', 6],
  ['createTime', 7],
];

const isView = (meta: TextRow): boolean => str(meta[0]).includes('VIEW');

/** The parts only base tables have, each by table name. */
interface TableParts {
  indexes: Map<string, IndexDef[]>;
  foreignKeys: Map<string, ForeignKeyDef[]>;
  referencedBy: ReferencesOf;
  checks: Map<string, CheckDef[]>;
  triggers: Map<string, TriggerDef[]>;
}

function viewStructure(
  database: string,
  table: string,
  columns: ColumnDef[],
  view: TextRow | undefined,
): TableStructure {
  const info: Record<string, string> = {};
  for (const [key, i] of [
    ['checkOption', 1],
    ['updatable', 2],
    ['securityType', 3],
    ['definer', 4],
  ] as const) {
    const value = view?.[i];
    if (value) info[key] = value;
  }
  return {
    ref: refIn(database, table, 'view'),
    columns,
    primaryKey: null,
    indexes: [],
    foreignKeys: [],
    referencedBy: [],
    checks: [],
    uniques: [],
    triggers: [],
    comment: null,
    info,
    definition: view?.[0] ?? null,
  };
}

function tableStructure(
  flavor: Flavor,
  database: string,
  table: string,
  meta: TextRow,
  { columns, onUpdate }: Columns,
  parts: TableParts,
): TableStructure {
  const indexes = parts.indexes.get(table) ?? [];
  const foreignKeys = parts.foreignKeys.get(table) ?? [];
  let checks = parts.checks.get(table) ?? [];

  if (flavor === 'mariadb') {
    for (const column of columns) {
      if (column.baseType !== 'longtext' || !checks.some((c) => isJsonCheck(column.name, c))) continue;
      column.dataType = 'json';
      column.baseType = 'json';
      checks = checks.filter((c) => !isJsonCheck(column.name, c));
    }
  }

  const primary = indexes.find((i) => i.primary);
  const primaryKey = primary ? primary.columns.map((c) => c.name ?? '') : null;
  for (const column of columns) {
    column.isPrimaryKey = primaryKey?.includes(column.name) ?? false;
    const fk = foreignKeys.find((f) => f.columns.length === 1 && f.columns[0] === column.name);
    if (fk)
      column.foreignKey = {
        schema: fk.referencedSchema,
        table: fk.referencedTable,
        column: fk.referencedColumns[0] ?? '',
      };
  }
  const uniques: UniqueDef[] = indexes
    .filter((i) => i.unique && !i.primary && i.columns.every((c) => c.name !== null && c.expression === null))
    .map((i) => ({ name: i.name, columns: i.columns.map((c) => c.name ?? '') }));

  const info: Record<string, string> = {};
  for (const [key, i] of INFO_COLUMNS) {
    const value = meta[i];
    if (value !== null && value !== undefined && value !== '') info[key] = value;
  }
  for (const [column, expression] of Object.entries(onUpdate)) info[`onUpdate.${column}`] = expression;

  return {
    ref: refIn(database, table, 'table'),
    columns,
    primaryKey,
    indexes,
    foreignKeys,
    referencedBy: parts.referencedBy(table),
    checks,
    uniques,
    triggers: parts.triggers.get(table) ?? [],
    comment: meta[8] ? meta[8] : null,
    info,
    definition: null,
  };
}

/**
 * The tables and views of a database (`table` null: those `objects()` lists), or the one named `table`. Each part is
 * one query for all of them, so a whole database takes the same handful of statements as one table.
 */
export async function readTables(
  session: CatalogSession,
  database: string,
  table: string | null,
): Promise<TableStructure[]> {
  const flavor = session.server.flavor;
  const target: Target = { database, table };
  const metas = byTable(
    await queryText(
      session,
      'SELECT TABLE_NAME, TABLE_TYPE, ENGINE, ROW_FORMAT, TABLE_COLLATION, AUTO_INCREMENT, DATA_LENGTH, ' +
        `INDEX_LENGTH, CREATE_TIME, TABLE_COMMENT FROM information_schema.TABLES WHERE ${filter(target)}`,
    ),
  );
  const listed = [...metas].flatMap(([name, [meta]]) => {
    const kind = TABLE_KINDS[str(meta?.[0])];
    return meta && (table !== null || kind === 'table' || kind === 'view') ? [{ name, meta }] : [];
  });
  if (listed.length === 0) return [];

  const columns = await readColumns(session, flavor, target);
  const views = listed.some(({ meta }) => isView(meta))
    ? byTable(
        await queryText(
          session,
          'SELECT TABLE_NAME, VIEW_DEFINITION, CHECK_OPTION, IS_UPDATABLE, SECURITY_TYPE, DEFINER ' +
            `FROM information_schema.VIEWS WHERE ${filter(target)}`,
        ),
      )
    : new Map<string, TextRow[]>();
  const parts: TableParts | null = listed.some(({ meta }) => !isView(meta))
    ? {
        indexes: await readIndexes(session, flavor, target),
        foreignKeys: await readForeignKeys(session, target),
        referencedBy: await readReferencedBy(session, flavor, target),
        checks: await readChecks(session, flavor, target),
        triggers: await readTriggers(session, target),
      }
    : null;

  return listed.map(({ name, meta }) => {
    const own = columns.get(name) ?? { columns: [], onUpdate: {} };
    return isView(meta) || !parts
      ? viewStructure(database, name, own.columns, views.get(name)?.[0])
      : tableStructure(flavor, database, name, meta, own, parts);
  });
}

export async function readTable(
  session: CatalogSession,
  database: string,
  ref: ObjectRef,
): Promise<TableStructure> {
  const [structure] = await readTables(session, database, ref.name);
  if (!structure) throw suiteError('NOT_FOUND', `Table ${database}.${ref.name} doesn't exist.`);
  return structure;
}
