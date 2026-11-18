import type { ColumnDef } from '@suite/contracts';

import { quoteIdentifier, stringLiteral } from '../dialect/quote';

// DDL text the introspector adds to DuckDB's own `sql` columns (WP 5.4 plan §2.8): comments, which DuckDB keeps apart,
// and enum types, which have no `sql` column.

const qualified = (schema: string, name: string) => `${quoteIdentifier(schema)}.${quoteIdentifier(name)}`;

/** `COMMENT ON` statements for a table's (or view's) comment and its columns'. */
export function commentStatements(
  kind: 'TABLE' | 'VIEW',
  schema: string,
  name: string,
  comment: string | null,
  columns: readonly Pick<ColumnDef, 'name' | 'comment'>[],
): string[] {
  const table = qualified(schema, name);
  return [
    ...(comment ? [`COMMENT ON ${kind} ${table} IS ${stringLiteral(comment)};`] : []),
    ...columns
      .filter((c) => c.comment)
      .map(
        (c) => `COMMENT ON COLUMN ${table}.${quoteIdentifier(c.name)} IS ${stringLiteral(c.comment ?? '')};`,
      ),
  ];
}

export const enumDdl = (schema: string, name: string, values: readonly string[]): string =>
  `CREATE TYPE ${qualified(schema, name)} AS ENUM (${values.map(stringLiteral).join(', ')});`;

/** DuckDB's stored `sql`, ending in exactly one `;`. */
export const statement = (sql: string): string => `${sql.trim().replace(/;+$/, '')};`;
