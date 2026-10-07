import {
  ftError,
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
import type { MysqlSession } from '../session';
import { lit, num, otherDatabase, queryText, refIn, str, type TextRow } from './catalog';
import { generatedOf, normalizeDefault, normalizeExpression, onUpdateOf, parseEnumValues } from './defaults';

// `table()` (WP 1.2 item 9) from information_schema, one query per part, each filtered on the table so the data
// dictionary can answer from its indexes.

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

async function readColumns(
  session: MysqlSession,
  flavor: Flavor,
  where: string,
  onUpdate: Record<string, string>,
): Promise<ColumnDef[]> {
  const rows = await queryText(
    session,
    'SELECT COLUMN_NAME, ORDINAL_POSITION, COLUMN_DEFAULT, IS_NULLABLE, DATA_TYPE, CHARACTER_MAXIMUM_LENGTH, ' +
      'NUMERIC_PRECISION, NUMERIC_SCALE, DATETIME_PRECISION, COLLATION_NAME, COLUMN_TYPE, EXTRA, COLUMN_COMMENT, ' +
      `GENERATION_EXPRESSION FROM information_schema.COLUMNS WHERE ${where} ORDER BY ORDINAL_POSITION`,
  );
  return rows.map((row: TextRow): ColumnDef => {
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
}

async function readIndexes(session: MysqlSession, flavor: Flavor, where: string): Promise<IndexDef[]> {
  const expression = flavor === 'mysql' ? 'EXPRESSION' : 'NULL';
  const rows = await queryText(
    session,
    `SELECT INDEX_NAME, NON_UNIQUE, COLUMN_NAME, SUB_PART, COLLATION, INDEX_TYPE, ${expression} ` +
      `FROM information_schema.STATISTICS WHERE ${where} ORDER BY INDEX_NAME, SEQ_IN_INDEX`,
  );
  const indexes = new Map<string, IndexDef>();
  for (const [name, nonUnique, column, subPart, collation, type, expr] of rows) {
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
}

async function readForeignKeys(
  session: MysqlSession,
  database: string,
  table: string,
): Promise<ForeignKeyDef[]> {
  const rows = await queryText(
    session,
    'SELECT k.CONSTRAINT_NAME, k.COLUMN_NAME, k.REFERENCED_TABLE_SCHEMA, k.REFERENCED_TABLE_NAME, ' +
      'k.REFERENCED_COLUMN_NAME, r.UPDATE_RULE, r.DELETE_RULE FROM information_schema.KEY_COLUMN_USAGE k ' +
      'JOIN information_schema.REFERENTIAL_CONSTRAINTS r ON r.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA ' +
      'AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME AND r.TABLE_NAME = k.TABLE_NAME ' +
      `WHERE k.TABLE_SCHEMA = ${lit(database)} AND k.TABLE_NAME = ${lit(table)} ` +
      `AND r.CONSTRAINT_SCHEMA = ${lit(database)} AND r.TABLE_NAME = ${lit(table)} ` +
      'AND k.REFERENCED_TABLE_NAME IS NOT NULL ORDER BY k.CONSTRAINT_NAME, k.ORDINAL_POSITION',
  );
  const keys = new Map<string, ForeignKeyDef>();
  for (const [name, column, refSchema, refTable, refColumn, onUpdate, onDelete] of rows) {
    let key = keys.get(str(name));
    if (!key) {
      key = {
        name: str(name),
        columns: [],
        referencedSchema: otherDatabase(database, refSchema ?? null),
        referencedTable: str(refTable),
        referencedColumns: [],
        onUpdate: FK_ACTIONS[str(onUpdate)] ?? 'noAction',
        onDelete: FK_ACTIONS[str(onDelete)] ?? 'noAction',
      };
      keys.set(key.name, key);
    }
    key.columns.push(str(column));
    key.referencedColumns.push(str(refColumn));
  }
  return [...keys.values()];
}

async function readReferencedBy(
  session: MysqlSession,
  database: string,
  table: string,
): Promise<TableStructure['referencedBy']> {
  // REFERENTIAL_CONSTRAINTS is filtered on the referenced table first, so this doesn't scan every key in the server.
  const rows = await queryText(
    session,
    'SELECT k.TABLE_SCHEMA, k.TABLE_NAME, k.CONSTRAINT_NAME, k.COLUMN_NAME ' +
      'FROM information_schema.REFERENTIAL_CONSTRAINTS r JOIN information_schema.KEY_COLUMN_USAGE k ' +
      'ON k.CONSTRAINT_SCHEMA = r.CONSTRAINT_SCHEMA AND k.CONSTRAINT_NAME = r.CONSTRAINT_NAME ' +
      'AND k.TABLE_NAME = r.TABLE_NAME ' +
      `WHERE r.UNIQUE_CONSTRAINT_SCHEMA = ${lit(database)} AND r.REFERENCED_TABLE_NAME = ${lit(table)} ` +
      `AND k.REFERENCED_TABLE_SCHEMA = ${lit(database)} AND k.REFERENCED_TABLE_NAME = ${lit(table)} ` +
      'ORDER BY k.TABLE_SCHEMA, k.TABLE_NAME, k.CONSTRAINT_NAME, k.ORDINAL_POSITION',
  );
  const refs = new Map<string, TableStructure['referencedBy'][number]>();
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

async function readChecks(
  session: MysqlSession,
  flavor: Flavor,
  database: string,
  table: string,
): Promise<CheckDef[]> {
  // MariaDB names column-level checks after the column, so check names are only unique per table there.
  const sameTable = flavor === 'mariadb' ? ' AND cc.TABLE_NAME = tc.TABLE_NAME' : '';
  const rows = await queryText(
    session,
    'SELECT tc.CONSTRAINT_NAME, cc.CHECK_CLAUSE FROM information_schema.TABLE_CONSTRAINTS tc ' +
      'JOIN information_schema.CHECK_CONSTRAINTS cc ON cc.CONSTRAINT_SCHEMA = tc.CONSTRAINT_SCHEMA ' +
      `AND cc.CONSTRAINT_NAME = tc.CONSTRAINT_NAME${sameTable} ` +
      `WHERE tc.TABLE_SCHEMA = ${lit(database)} AND tc.TABLE_NAME = ${lit(table)} ` +
      `AND cc.CONSTRAINT_SCHEMA = ${lit(database)} AND tc.CONSTRAINT_TYPE = 'CHECK' ORDER BY tc.CONSTRAINT_NAME`,
  );
  return rows.map(([name, clause]) => ({
    name: str(name),
    expression: normalizeExpression(flavor, str(clause)),
  }));
}

async function readTriggers(session: MysqlSession, where: string): Promise<TriggerDef[]> {
  const rows = await queryText(
    session,
    'SELECT TRIGGER_NAME, ACTION_TIMING, EVENT_MANIPULATION, ACTION_STATEMENT FROM information_schema.TRIGGERS ' +
      `WHERE ${where} ORDER BY ACTION_TIMING, EVENT_MANIPULATION, ACTION_ORDER, TRIGGER_NAME`,
  );
  return rows.map(([name, timing, event, statement]) => ({
    name: str(name),
    timing: str(timing),
    events: [str(event)],
    definition: str(statement),
    enabled: true,
  }));
}

const INFO_COLUMNS: [string, number][] = [
  ['engine', 1],
  ['rowFormat', 2],
  ['collation', 3],
  ['autoIncrement', 4],
  ['dataLength', 5],
  ['indexLength', 6],
  ['createTime', 7],
];

export async function readTable(
  session: MysqlSession,
  database: string,
  ref: ObjectRef,
): Promise<TableStructure> {
  const flavor = session.server.flavor;
  const table = ref.name;
  const [meta] = await queryText(
    session,
    'SELECT TABLE_TYPE, ENGINE, ROW_FORMAT, TABLE_COLLATION, AUTO_INCREMENT, DATA_LENGTH, INDEX_LENGTH, ' +
      `CREATE_TIME, TABLE_COMMENT FROM information_schema.TABLES WHERE TABLE_SCHEMA = ${lit(database)} ` +
      `AND TABLE_NAME = ${lit(table)}`,
  );
  if (!meta) throw ftError('NOT_FOUND', `Table ${database}.${table} doesn't exist.`);
  const isView = str(meta[0]).includes('VIEW');

  const inTable = `TABLE_SCHEMA = ${lit(database)} AND TABLE_NAME = ${lit(table)}`;
  const onUpdate: Record<string, string> = {};
  const columns = await readColumns(session, flavor, inTable, onUpdate);
  const info: Record<string, string> = {};

  if (isView) {
    const [view] = await queryText(
      session,
      'SELECT VIEW_DEFINITION, CHECK_OPTION, IS_UPDATABLE, SECURITY_TYPE, DEFINER FROM information_schema.VIEWS ' +
        `WHERE ${inTable}`,
    );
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

  const indexes = await readIndexes(session, flavor, inTable);
  const foreignKeys = await readForeignKeys(session, database, table);
  const referencedBy = await readReferencedBy(session, database, table);
  let checks = await readChecks(session, flavor, database, table);
  const triggers = await readTriggers(
    session,
    `EVENT_OBJECT_SCHEMA = ${lit(database)} AND EVENT_OBJECT_TABLE = ${lit(table)}`,
  );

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
    referencedBy,
    checks,
    uniques,
    triggers,
    comment: meta[8] ? meta[8] : null,
    info,
    definition: null,
  };
}
