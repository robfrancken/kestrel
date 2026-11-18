import type {
  ColumnDefinition,
  ForeignKeyDefinition,
  IndexDefinition,
  TableDefinition,
} from '@suite/contracts';
import type { Dialect } from '@suite/driver-api';

// The DDL a DiffItem shows for each side (WP 5.12 §2.7, the side-by-side view). Display only: scripts are built from
// the plan through the dialect, never from this text. Tables show the dialect's own CREATE TABLE; their parts show
// a fragment of it.

const FK_ACTIONS = {
  noAction: 'NO ACTION',
  restrict: 'RESTRICT',
  cascade: 'CASCADE',
  setNull: 'SET NULL',
  setDefault: 'SET DEFAULT',
} as const;

const list = (dialect: Dialect, names: string[]): string =>
  `(${names.map((n) => dialect.quoteIdentifier(n)).join(', ')})`;

/** The dialect's CREATE TABLE statements, or null when it refuses the definition. */
export async function createTableText(dialect: Dialect, table: TableDefinition): Promise<string | null> {
  try {
    const { statements } = await dialect.structure({ kind: 'createTable', table }, null);
    return statements.map((sql) => `${sql};`).join('\n\n');
  } catch {
    return null;
  }
}

export function columnText(dialect: Dialect, column: ColumnDefinition): string {
  let sql = `${dialect.quoteIdentifier(column.name)} ${column.dataType}`;
  if (column.autoIncrement) sql += ' (auto-increment)';
  if (column.default.kind === 'expression') sql += ` DEFAULT ${column.default.sql}`;
  if (column.default.kind === 'null') sql += ' DEFAULT NULL';
  if (!column.nullable) sql += ' NOT NULL';
  if (column.collation !== null) sql += ` COLLATE ${column.collation}`;
  return sql;
}

export function indexText(dialect: Dialect, table: string, index: IndexDefinition): string {
  const columns = index.columns
    .map(
      (c) =>
        (c.name !== undefined ? dialect.quoteIdentifier(c.name) : `(${c.expression ?? ''})`) +
        (c.order === 'desc' ? ' DESC' : ''),
    )
    .join(', ');
  const using = index.method === undefined ? '' : ` USING ${index.method}`;
  const where = index.where === undefined ? '' : ` WHERE ${index.where}`;
  return `CREATE ${index.unique ? 'UNIQUE ' : ''}INDEX ${dialect.quoteIdentifier(index.name ?? '')} ON ${dialect.quoteIdentifier(table)}${using} (${columns})${where}`;
}

const named = (dialect: Dialect, name: string | null) =>
  name === null ? '' : `CONSTRAINT ${dialect.quoteIdentifier(name)} `;

export const primaryKeyText = (dialect: Dialect, columns: string[]) =>
  `PRIMARY KEY ${list(dialect, columns)}`;

export const uniqueText = (dialect: Dialect, unique: { name: string | null; columns: string[] }) =>
  `${named(dialect, unique.name)}UNIQUE ${list(dialect, unique.columns)}`;

export const checkText = (dialect: Dialect, check: { name: string | null; expression: string }) =>
  `${named(dialect, check.name)}CHECK (${check.expression})`;

export function foreignKeyText(dialect: Dialect, fk: ForeignKeyDefinition): string {
  const table = fk.referencedSchema === null ? '' : `${dialect.quoteIdentifier(fk.referencedSchema)}.`;
  return (
    `${named(dialect, fk.name)}FOREIGN KEY ${list(dialect, fk.columns)} REFERENCES ${table}` +
    `${dialect.quoteIdentifier(fk.referencedTable)} ${list(dialect, fk.referencedColumns)}` +
    ` ON UPDATE ${FK_ACTIONS[fk.onUpdate]} ON DELETE ${FK_ACTIONS[fk.onDelete]}`
  );
}
