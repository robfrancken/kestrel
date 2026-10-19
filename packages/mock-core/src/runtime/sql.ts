import {
  suiteError,
  type CellValue,
  type ColumnDef,
  type ColumnDefinition,
  type DefaultValue,
  type FilterCondition,
  type FilterGroup,
  type ObjectRef,
  type RowChange,
  type SortSpec,
  type StructureOperation,
  type TableChange,
  type TableStructure,
} from '@suite/contracts';

import { isMysqlFamily, literal, quoteIdentifier, textOf, type MockEngine } from '../fixtures/engines';

// Plausible SQL in each engine's flavour, for table.sql, edits and structure previews, and DDL. The mock never runs
// it: the in-memory data changes directly. It is deterministic, as the real dialects must be (spec 02 §7.5).

const q = (engine: MockEngine, name: string): string => quoteIdentifier(engine, name);

export function qualify(engine: MockEngine, ref: Pick<ObjectRef, 'database' | 'schema' | 'name'>): string {
  if (engine === 'postgres')
    return ref.schema === null ? q(engine, ref.name) : `${q(engine, ref.schema)}.${q(engine, ref.name)}`;
  if (isMysqlFamily(engine) && ref.database !== null)
    return `${q(engine, ref.database)}.${q(engine, ref.name)}`;
  return q(engine, ref.name);
}

function likeSql(
  engine: MockEngine,
  column: string,
  value: CellValue,
  before: string,
  after: string,
  not: boolean,
): string {
  const pattern = `${before}${textOf(value).replace(/[\\%_]/g, '\\$&')}${after}`;
  const op = engine === 'postgres' ? 'ILIKE' : 'LIKE';
  const escape = isMysqlFamily(engine) ? '' : " ESCAPE '\\'";
  return `${column} ${not ? 'NOT ' : ''}${op} ${literal(engine, pattern)}${escape}`;
}

function conditionSql(engine: MockEngine, c: FilterCondition): string {
  if (c.operator === 'raw') return `(${c.rawSql ?? 'TRUE'})`;
  if (c.column === null) throw suiteError('INVALID_INPUT', `Filter operator ${c.operator} needs a column`);
  const col = q(engine, c.column);
  const values = Array.isArray(c.value) ? c.value : c.value === null ? [] : [c.value];
  const value = Array.isArray(c.value) ? (c.value[0] ?? null) : c.value;
  const lit = (v: CellValue): string => literal(engine, v);
  switch (c.operator) {
    case 'eq':
      return value === null ? `${col} IS NULL` : `${col} = ${lit(value)}`;
    case 'neq':
      return value === null ? `${col} IS NOT NULL` : `${col} <> ${lit(value)}`;
    case 'lt':
      return `${col} < ${lit(value)}`;
    case 'lte':
      return `${col} <= ${lit(value)}`;
    case 'gt':
      return `${col} > ${lit(value)}`;
    case 'gte':
      return `${col} >= ${lit(value)}`;
    case 'contains':
      return likeSql(engine, col, value, '%', '%', false);
    case 'notContains':
      return likeSql(engine, col, value, '%', '%', true);
    case 'startsWith':
      return likeSql(engine, col, value, '', '%', false);
    case 'endsWith':
      return likeSql(engine, col, value, '%', '', false);
    case 'isNull':
      return `${col} IS NULL`;
    case 'isNotNull':
      return `${col} IS NOT NULL`;
    case 'isEmpty':
      return `${col} = ''`;
    case 'isNotEmpty':
      return `${col} <> ''`;
    case 'in':
      return values.length === 0 ? '1 = 0' : `${col} IN (${values.map(lit).join(', ')})`;
    case 'notIn':
      return values.length === 0 ? '1 = 1' : `${col} NOT IN (${values.map(lit).join(', ')})`;
    case 'between':
      return `${col} BETWEEN ${lit(values[0] ?? null)} AND ${lit(values[1] ?? null)}`;
    case 'isTrue':
      return `${col} = ${lit(true)}`;
    case 'isFalse':
      return `${col} = ${lit(false)}`;
  }
}

export function whereSql(engine: MockEngine, group: FilterGroup | null): string | null {
  if (!group?.enabled) return null;
  const parts = group.items.flatMap((item) => {
    if (!item.enabled) return [];
    if (item.type === 'condition') return [conditionSql(engine, item)];
    const nested = whereSql(engine, item);
    return nested === null ? [] : [`(${nested})`];
  });
  return parts.length === 0 ? null : parts.join(group.op === 'and' ? ' AND ' : ' OR ');
}

export function selectSql(
  engine: MockEngine,
  q2: {
    ref: ObjectRef;
    columns?: string[] | null;
    filters: FilterGroup | null;
    sort: SortSpec[];
    limit: number;
    offset: number;
  },
): string {
  const columns = q2.columns?.length ? q2.columns.map((c) => q(engine, c)).join(', ') : '*';
  const where = whereSql(engine, q2.filters);
  const order = q2.sort.map((s) => `${q(engine, s.column)} ${s.direction.toUpperCase()}`).join(', ');
  return (
    `SELECT ${columns} FROM ${qualify(engine, q2.ref)}` +
    (where === null ? '' : ` WHERE ${where}`) +
    (order === '' ? '' : ` ORDER BY ${order}`) +
    ` LIMIT ${q2.limit} OFFSET ${q2.offset}`
  );
}

export function countSql(engine: MockEngine, ref: ObjectRef, filters: FilterGroup | null): string {
  const where = whereSql(engine, filters);
  return `SELECT COUNT(*) FROM ${qualify(engine, ref)}${where === null ? '' : ` WHERE ${where}`}`;
}

/** One statement per change; key columns identify rows, and columns follow the table's order. */
export function rowChangeSql(
  engine: MockEngine,
  ref: ObjectRef,
  structure: TableStructure,
  keyColumns: string[],
  changes: RowChange[],
): string[] {
  const table = qualify(engine, ref);
  const order = new Map(structure.columns.map((c) => [c.name, c.ordinal]));
  const ordered = (names: string[]): string[] => {
    for (const name of names)
      if (!order.has(name)) throw suiteError('INVALID_INPUT', `Unknown column "${name}" in ${ref.name}`);
    return [...names].sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
  };
  const where = (key: Record<string, CellValue>): string =>
    keyColumns
      .map((c) => {
        if (!(c in key)) throw suiteError('INVALID_INPUT', `Missing key column "${c}"`);
        const v = key[c] ?? null;
        return v === null ? `${q(engine, c)} IS NULL` : `${q(engine, c)} = ${literal(engine, v)}`;
      })
      .join(' AND ');
  const returning = engine === 'postgres' || engine === 'sqlite' ? ' RETURNING *' : '';
  return changes.map((change) => {
    switch (change.op) {
      case 'insert': {
        const columns = ordered(Object.keys(change.values));
        return columns.length === 0
          ? `INSERT INTO ${table} DEFAULT VALUES${returning}`
          : `INSERT INTO ${table} (${columns.map((c) => q(engine, c)).join(', ')}) VALUES (${columns
              .map((c) => literal(engine, change.values[c] ?? null))
              .join(', ')})${returning}`;
      }
      case 'update': {
        const set = ordered(Object.keys(change.set))
          .map((c) => `${q(engine, c)} = ${literal(engine, change.set[c] ?? null)}`)
          .join(', ');
        return `UPDATE ${table} SET ${set} WHERE ${where(change.key)}${returning}`;
      }
      case 'delete':
        return `DELETE FROM ${table} WHERE ${where(change.key)}`;
    }
  });
}

function defaultSql(engine: MockEngine, value: DefaultValue): string | null {
  switch (value.kind) {
    case 'none':
      return null;
    case 'null':
      return 'NULL';
    case 'literal':
      return literal(engine, value.value);
    case 'expression':
      return value.sql;
  }
}

function columnSql(engine: MockEngine, column: ColumnDefinition): string {
  let sql = `${q(engine, column.name)} ${column.dataType}`;
  if (!column.nullable) sql += ' NOT NULL';
  if (column.autoIncrement && isMysqlFamily(engine)) sql += ' AUTO_INCREMENT';
  const fallback = defaultSql(engine, column.default);
  if (fallback !== null) sql += ` DEFAULT ${fallback}`;
  if (column.comment !== null && isMysqlFamily(engine)) sql += ` COMMENT ${literal(engine, column.comment)}`;
  return sql;
}

type AlterColumn = Extract<TableChange, { kind: 'alterColumn' }>;

const currentColumn = (current: TableStructure | null, change: AlterColumn): ColumnDef | undefined =>
  current?.columns.find((c) => c.name === change.name);

/** Whether an alterColumn changes the column's type; an unknown column counts as changed. */
function changesType(current: TableStructure | null, change: AlterColumn): boolean {
  const column = currentColumn(current, change);
  return !column || column.dataType.toLowerCase() !== change.column.dataType.toLowerCase();
}

/** As the core's Postgres dialect alters a column (driver-postgres structure.ts): only what differs from `current`. */
function postgresAlterColumn(table: string, change: AlterColumn, current: TableStructure | null): string[] {
  const engine = 'postgres';
  const { name, column: next } = change;
  const now = currentColumn(current, change);
  const col = q(engine, name);
  const alter = (sql: string): string => `ALTER TABLE ${table} ALTER COLUMN ${col} ${sql}`;
  const statements: string[] = [];
  if (changesType(current, change) || (now?.collation ?? null) !== next.collation) {
    const collate = next.collation === null ? '' : ` COLLATE ${q(engine, next.collation)}`;
    statements.push(alter(`TYPE ${next.dataType}${collate} USING ${col}::${next.dataType}`));
  }
  if (!now || now.nullable !== next.nullable)
    statements.push(alter(next.nullable ? 'DROP NOT NULL' : 'SET NOT NULL'));
  const isIdentity = now?.identity !== null && now?.identity !== undefined;
  if (next.autoIncrement && !isIdentity && !(now?.autoIncrement ?? false))
    statements.push(alter('ADD GENERATED BY DEFAULT AS IDENTITY'));
  else if (!next.autoIncrement && isIdentity) statements.push(alter('DROP IDENTITY IF EXISTS'));
  if (!next.autoIncrement) {
    const fallback = defaultSql(engine, next.default);
    if (!now || now.default !== fallback)
      statements.push(alter(fallback === null ? 'DROP DEFAULT' : `SET DEFAULT ${fallback}`));
  }
  if (!now || now.comment !== next.comment)
    statements.push(
      `COMMENT ON COLUMN ${table}.${col} IS ${next.comment === null ? 'NULL' : literal(engine, next.comment)}`,
    );
  if (next.name !== name)
    statements.push(`ALTER TABLE ${table} RENAME COLUMN ${col} TO ${q(engine, next.name)}`);
  return statements;
}

function changeSql(
  engine: MockEngine,
  table: string,
  change: TableChange,
  current: TableStructure | null = null,
): string[] {
  const alter = `ALTER TABLE ${table}`;
  const cols = (names: string[]): string => names.map((n) => q(engine, n)).join(', ');
  switch (change.kind) {
    case 'addColumn': {
      const position =
        isMysqlFamily(engine) && change.after !== undefined
          ? change.after === null
            ? ' FIRST'
            : ` AFTER ${q(engine, change.after)}`
          : '';
      return [`${alter} ADD COLUMN ${columnSql(engine, change.column)}${position}`];
    }
    case 'alterColumn':
      if (isMysqlFamily(engine)) return [`${alter} MODIFY COLUMN ${columnSql(engine, change.column)}`];
      if (engine === 'postgres') return postgresAlterColumn(table, change, current);
      return [`${alter} ALTER COLUMN ${q(engine, change.name)} TYPE ${change.column.dataType}`];
    case 'dropColumn':
      return [`${alter} DROP COLUMN ${q(engine, change.name)}`];
    case 'renameColumn':
      return [`${alter} RENAME COLUMN ${q(engine, change.name)} TO ${q(engine, change.newName)}`];
    case 'addIndex': {
      const name = change.index.name === null ? '' : `${q(engine, change.index.name)} `;
      const columns = change.index.columns.map((c) =>
        c.name !== undefined
          ? q(engine, c.name) + (c.order ? ` ${c.order.toUpperCase()}` : '')
          : `(${c.expression ?? ''})`,
      );
      return [
        `CREATE ${change.index.unique ? 'UNIQUE ' : ''}INDEX ${name}ON ${table} (${columns.join(', ')})`,
      ];
    }
    case 'dropIndex':
      return [
        isMysqlFamily(engine)
          ? `DROP INDEX ${q(engine, change.name)} ON ${table}`
          : `DROP INDEX ${q(engine, change.name)}`,
      ];
    case 'addForeignKey': {
      const fk = change.foreignKey;
      const name = fk.name === null ? '' : `CONSTRAINT ${q(engine, fk.name)} `;
      const actions = (what: string, action: string): string =>
        action === 'noAction' ? '' : ` ON ${what} ${action.replace(/[A-Z]/g, (c) => ` ${c}`).toUpperCase()}`;
      return [
        `${alter} ADD ${name}FOREIGN KEY (${cols(fk.columns)}) REFERENCES ${q(engine, fk.referencedTable)} (${cols(fk.referencedColumns)})${actions('UPDATE', fk.onUpdate)}${actions('DELETE', fk.onDelete)}`,
      ];
    }
    case 'dropForeignKey':
      return [
        isMysqlFamily(engine)
          ? `${alter} DROP FOREIGN KEY ${q(engine, change.name)}`
          : `${alter} DROP CONSTRAINT ${q(engine, change.name)}`,
      ];
    case 'addCheck':
      return [
        `${alter} ADD ${change.name === null ? '' : `CONSTRAINT ${q(engine, change.name)} `}CHECK (${change.expression})`,
      ];
    case 'dropCheck':
    case 'dropUnique':
      return [`${alter} DROP CONSTRAINT ${q(engine, change.name)}`];
    case 'addUnique':
      return [
        `${alter} ADD ${change.name === null ? '' : `CONSTRAINT ${q(engine, change.name)} `}UNIQUE (${cols(change.columns)})`,
      ];
    case 'setPrimaryKey':
      return change.columns === null
        ? [`${alter} DROP PRIMARY KEY`]
        : [`${alter} ADD PRIMARY KEY (${cols(change.columns)})`];
    case 'setComment':
      return isMysqlFamily(engine)
        ? [`${alter} COMMENT = ${literal(engine, change.comment ?? '')}`]
        : [
            `COMMENT ON TABLE ${table} IS ${change.comment === null ? 'NULL' : literal(engine, change.comment)}`,
          ];
  }
}

const OBJECT_WORDS: Record<string, string> = {
  table: 'TABLE',
  view: 'VIEW',
  materializedView: 'MATERIALIZED VIEW',
  function: 'FUNCTION',
  procedure: 'PROCEDURE',
  trigger: 'TRIGGER',
  sequence: 'SEQUENCE',
  type: 'TYPE',
  index: 'INDEX',
  schema: 'SCHEMA',
  database: 'DATABASE',
};

/**
 * The statements a structure operation needs (spec 02 §5.14), as structure.preview shows them. An alterTable is built
 * from the table's `current` structure, as the core builds it.
 */
export function structureSql(
  engine: MockEngine,
  op: StructureOperation,
  current: TableStructure | null = null,
): { statements: string[]; warnings: string[]; transactional: boolean } {
  const transactional = !isMysqlFamily(engine);
  switch (op.kind) {
    case 'createTable': {
      const t = op.table;
      const parts = t.columns.map((c) => columnSql(engine, c));
      if (t.primaryKey) parts.push(`PRIMARY KEY (${t.primaryKey.map((c) => q(engine, c)).join(', ')})`);
      for (const u of t.uniques)
        parts.push(
          `${u.name ? `CONSTRAINT ${q(engine, u.name)} ` : ''}UNIQUE (${u.columns.map((c) => q(engine, c)).join(', ')})`,
        );
      for (const c of t.checks)
        parts.push(`${c.name ? `CONSTRAINT ${q(engine, c.name)} ` : ''}CHECK (${c.expression})`);
      const table = qualify(engine, { database: t.database, schema: t.schema, name: t.name });
      const statements = [`CREATE TABLE ${table} (\n  ${parts.join(',\n  ')}\n)`];
      for (const index of t.indexes)
        statements.push(...changeSql(engine, table, { kind: 'addIndex', index }));
      for (const foreignKey of t.foreignKeys)
        statements.push(...changeSql(engine, table, { kind: 'addForeignKey', foreignKey }));
      if (t.comment !== null)
        statements.push(...changeSql(engine, table, { kind: 'setComment', comment: t.comment }));
      return { statements, warnings: [], transactional };
    }
    case 'alterTable': {
      const table = qualify(engine, op.ref);
      return {
        statements: op.changes.flatMap((change) => changeSql(engine, table, change, current)),
        warnings: op.changes.flatMap((c) =>
          c.kind === 'dropColumn'
            ? [`Dropping column "${c.name}" deletes its data.`]
            : c.kind === 'alterColumn' && changesType(current, c)
              ? [`Changing the type of "${c.name}" may fail or lose precision for existing rows.`]
              : [],
        ),
        transactional,
      };
    }
    case 'dropObject': {
      const word = OBJECT_WORDS[op.ref.kind] ?? 'TABLE';
      const signature = op.ref.signature !== undefined ? `(${op.ref.signature})` : '';
      const target =
        op.ref.kind === 'database' || op.ref.kind === 'schema'
          ? q(engine, op.ref.name)
          : qualify(engine, op.ref) + signature;
      return {
        statements: [`DROP ${word} ${target}${op.cascade && engine === 'postgres' ? ' CASCADE' : ''}`],
        warnings: [
          `This permanently deletes ${op.ref.kind} "${op.ref.name}"${op.ref.kind === 'table' ? ' and all its rows' : ''}.`,
        ],
        transactional: transactional && op.ref.kind !== 'database',
      };
    }
    case 'truncateTable': {
      const options =
        engine === 'postgres'
          ? `${op.restartIdentity ? ' RESTART IDENTITY' : ''}${op.cascade ? ' CASCADE' : ''}`
          : '';
      return {
        statements: [
          engine === 'sqlite'
            ? `DELETE FROM ${qualify(engine, op.ref)}`
            : `TRUNCATE TABLE ${qualify(engine, op.ref)}${options}`,
        ],
        warnings: [`This deletes every row in "${op.ref.name}".`],
        transactional,
      };
    }
    case 'renameObject':
      return {
        statements: [
          isMysqlFamily(engine)
            ? `RENAME TABLE ${qualify(engine, op.ref)} TO ${q(engine, op.newName)}`
            : `ALTER ${OBJECT_WORDS[op.ref.kind] ?? 'TABLE'} ${qualify(engine, op.ref)} RENAME TO ${q(engine, op.newName)}`,
        ],
        warnings: [],
        transactional,
      };
    case 'createSchema':
      return { statements: [`CREATE SCHEMA ${q(engine, op.name)}`], warnings: [], transactional };
    case 'createDatabase':
      return {
        statements: [`CREATE DATABASE ${q(engine, op.name)}`],
        warnings: engine === 'postgres' ? ['CREATE DATABASE cannot run inside a transaction.'] : [],
        transactional: false,
      };
  }
}

/** A CREATE statement for a table or view (schema.ddl). */
export function ddlSql(engine: MockEngine, structure: TableStructure): string {
  const { ref } = structure;
  if (ref.kind !== 'table') {
    const word = ref.kind === 'materializedView' ? 'MATERIALIZED VIEW' : 'VIEW';
    return `CREATE ${word} ${qualify(engine, ref)} AS\n${structure.definition ?? 'SELECT 1'};`;
  }
  const { statements } = structureSql(engine, {
    kind: 'createTable',
    table: {
      database: ref.database,
      schema: ref.schema,
      name: ref.name,
      columns: structure.columns.map((c) => ({
        name: c.name,
        dataType: c.dataType,
        nullable: c.nullable,
        default: c.default === null ? { kind: 'none' } : { kind: 'expression', sql: c.default },
        autoIncrement: c.autoIncrement,
        comment: c.comment,
        collation: c.collation,
      })),
      primaryKey: structure.primaryKey,
      indexes: structure.indexes
        .filter((i) => !i.primary && !structure.uniques.some((u) => u.name === i.name))
        .map((i) => ({
          name: i.name,
          unique: i.unique,
          columns: i.columns.map((c) =>
            c.name !== null ? { name: c.name } : { expression: c.expression ?? '' },
          ),
        })),
      foreignKeys: structure.foreignKeys,
      checks: structure.checks,
      uniques: structure.uniques,
      comment: structure.comment,
      options: {},
    },
  });
  return statements.map((s) => `${s};`).join('\n');
}
