import {
  suiteError,
  type ColumnDef,
  type DataTypeSpec,
  type DefaultValue,
  type StructureOperation,
  type TableChange,
  type TableStructure,
} from '@suite/contracts';
import type { Dialect } from '@suite/driver-api';

import { createPostgresDialect } from '#driver-postgres/dialect';
import { literal } from '#driver-postgres/dialect/literals';
import { checkFragment, qualify, quoteIdentifier, stringLiteral } from '#driver-postgres/dialect/quote';
import { structureSql, type StructureResult } from '#driver-postgres/dialect/structure';

// Amazon Redshift's Dialect (WP 5.6 plan §2.3, Task 5.4): Postgres's SQL in its 'redshift' string mode, where a string
// doubles its quotes and backslashes and never writes E'…', so it ends in the same place whether Redshift reads
// backslashes as escapes or not (Q8); binary is from_hex('…'), and filters cast to VARCHAR(65535). The structure
// changes Redshift can't make are refused before anything runs, naming the limit; auto-increment is IDENTITY(1, 1),
// which only CREATE TABLE can add. No security DDL and no kill (Q11).

const STRINGS = 'redshift';

const t = (
  name: string,
  category: DataTypeSpec['category'],
  params: DataTypeSpec['params'] = 'none',
  extra: Partial<DataTypeSpec> = {},
): DataTypeSpec => ({ name, category, params, ...extra });

const REDSHIFT_TYPES: readonly DataTypeSpec[] = [
  t('SMALLINT', 'numeric', 'none', { aliases: ['INT2'] }),
  t('INTEGER', 'numeric', 'none', { aliases: ['INT', 'INT4'] }),
  t('BIGINT', 'numeric', 'none', { aliases: ['INT8'] }),
  t('DECIMAL', 'numeric', 'precisionScale', { aliases: ['NUMERIC'] }),
  t('REAL', 'numeric', 'none', { aliases: ['FLOAT4'] }),
  t('DOUBLE PRECISION', 'numeric', 'none', { aliases: ['FLOAT8', 'FLOAT'] }),
  t('BOOLEAN', 'boolean', 'none', { aliases: ['BOOL'] }),
  t('CHAR', 'text', 'length', { defaultLength: 1, aliases: ['CHARACTER', 'BPCHAR'] }),
  t('VARCHAR', 'text', 'length', { defaultLength: 256, aliases: ['CHARACTER VARYING', 'TEXT'] }),
  t('DATE', 'datetime'),
  t('TIME', 'datetime'),
  t('TIMETZ', 'datetime'),
  t('TIMESTAMP', 'datetime'),
  t('TIMESTAMPTZ', 'datetime'),
  t('INTERVAL YEAR TO MONTH', 'datetime'),
  t('INTERVAL DAY TO SECOND', 'datetime'),
  t('SUPER', 'json'),
  t('VARBYTE', 'binary', 'length', { aliases: ['VARBINARY', 'BINARY VARYING'] }),
  t('GEOMETRY', 'geometry'),
  t('GEOGRAPHY', 'geometry'),
  t('HLLSKETCH', 'other'),
];

const refused = (what: string) => suiteError('INVALID_INPUT', `Amazon Redshift can’t ${what}.`);

/** A VARCHAR's length (`VARCHAR(20)`, `character varying(20)`), or null for any other type. */
const varcharLength = (type: string): number | null => {
  const match = /^(?:varchar|character varying)\s*\(\s*(\d+)\s*\)$/i.exec(type.trim());
  return match ? Number(match[1]) : null;
};

/** A default as SQL, as Postgres's structure writes it; null for none. */
function defaultSql(value: DefaultValue): string | null {
  switch (value.kind) {
    case 'none':
      return null;
    case 'null':
      return 'NULL';
    case 'literal':
      return literal(value.value, STRINGS);
    case 'expression':
      return value.sql;
  }
}

/**
 * An ALTER COLUMN Redshift can run: a longer VARCHAR (without USING), a comment, a new name. Nullability, defaults,
 * auto-increment, collations and other type changes are refused.
 */
function alterColumn(
  table: string,
  change: Extract<TableChange, { kind: 'alterColumn' }>,
  current: ColumnDef | undefined,
): string[] {
  const { name, column: next } = change;
  if (!current) throw refused('change a column without its current definition');
  const col = quoteIdentifier(name);
  if (current.nullable !== next.nullable)
    throw refused(next.nullable ? 'drop NOT NULL from a column' : 'add NOT NULL to a column');
  if (current.autoIncrement !== next.autoIncrement)
    throw refused('add or drop IDENTITY on an existing column');
  if (!next.autoIncrement && defaultSql(next.default) !== current.default)
    throw refused('change a column’s default');
  if ((current.collation ?? null) !== next.collation) throw refused('change a column’s collation');
  const statements: string[] = [];
  if (current.dataType.toLowerCase() !== next.dataType.toLowerCase()) {
    const from = varcharLength(current.dataType);
    const to = varcharLength(next.dataType);
    if (from === null || to === null || to <= from)
      throw refused('change a column’s type, except to lengthen a VARCHAR');
    statements.push(`ALTER TABLE ${table} ALTER COLUMN ${col} TYPE ${checkFragment(next.dataType, 'type')}`);
  }
  if ((current.comment ?? null) !== next.comment)
    statements.push(
      `COMMENT ON COLUMN ${table}.${col} IS ${next.comment === null ? 'NULL' : stringLiteral(next.comment, STRINGS)}`,
    );
  if (next.name !== name)
    statements.push(`ALTER TABLE ${table} RENAME COLUMN ${col} TO ${quoteIdentifier(next.name)}`);
  return statements;
}

/** Postgres's structure in Redshift's string mode and IDENTITY(1, 1). */
const postgresStructure = (op: StructureOperation, current: TableStructure | null): StructureResult =>
  structureSql(op, current, STRINGS, 'redshiftIdentity');

export function redshiftStructure(op: StructureOperation, current: TableStructure | null): StructureResult {
  const result = (statements: string[], warnings: string[] = []): StructureResult => ({
    statements,
    warnings,
    // Redshift commits some schema changes (ALTER COLUMN … TYPE) only outside a transaction block.
    transactional: false,
  });
  if (op.kind === 'createTable') {
    if (op.table.indexes.length > 0) throw refused('create an index: it has none');
    if (op.table.checks.length > 0) throw refused('create a CHECK constraint');
    const { statements, warnings } = postgresStructure(op, current);
    return result(statements, warnings);
  }
  if (op.kind !== 'alterTable') {
    const { statements, warnings } = postgresStructure(op, current);
    return result(statements, warnings);
  }
  const table = qualify(op.ref);
  const statements: string[] = [];
  const warnings: string[] = [];
  // One change at a time: Redshift's ALTER TABLE takes one ADD COLUMN per statement.
  for (const change of op.changes) {
    switch (change.kind) {
      case 'addIndex':
      case 'dropIndex':
        throw refused('create or drop an index: it has none');
      case 'addCheck':
        throw refused('create a CHECK constraint');
      case 'addColumn':
        if (change.column.autoIncrement) throw refused('add an IDENTITY column to an existing table');
        break;
      case 'alterColumn':
        statements.push(
          ...alterColumn(
            table,
            change,
            current?.columns.find((column) => column.name === change.name),
          ),
        );
        continue;
      default:
        break;
    }
    const one = postgresStructure({ kind: 'alterTable', ref: op.ref, changes: [change] }, current);
    statements.push(...one.statements);
    warnings.push(...one.warnings);
  }
  return result(statements, warnings);
}

/** The same for every cluster: Redshift's strings and SQL don't change with its build. */
export function redshiftDialectFor(): Dialect {
  const postgres = createPostgresDialect({ standardStrings: STRINGS });
  const dialect: Dialect = {
    ...postgres,
    engine: 'redshift',
    sqlToolsDialect: 'redshift',
    formatterLanguage: 'redshift',
    typeCatalog: () => REDSHIFT_TYPES.map((type) => structuredClone(type)),
    structure: redshiftStructure,
  };
  delete dialect.security;
  delete dialect.kill;
  return dialect;
}
