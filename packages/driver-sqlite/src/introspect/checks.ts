import type { CheckDef } from '@suite/contracts';

import { parseTableSql } from './table-sql';

// Check constraints (WP 1.3 item 7): SQLite has no pragma for them, so they come from the stored CREATE TABLE text.
// Unnamed checks get a stable name, numbered in definition order.

export function checksOf(table: string, sql: string): CheckDef[] {
  return parseTableSql(sql).checks.map((check, i) => ({
    name: check.name ?? `${table}_check_${i + 1}`,
    expression: check.expression,
  }));
}
