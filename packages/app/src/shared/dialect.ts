import type { EngineId } from '@suite/contracts';
import type { SqlDialect } from '@suite/sql-tools';

// The @suite/sql-tools dialect an engine's SQL is written in, for features that highlight, split or classify it
// (WP 5.12 §2.7). Several features still keep a copy of their own; moving them here is a cleanup of its own.

const DIALECTS: readonly SqlDialect[] = ['postgres', 'mysql', 'mariadb', 'sqlite', 'duckdb'];

export function dialectOf(engine: EngineId | null | undefined): SqlDialect {
  return DIALECTS.find((d) => d === engine) ?? 'generic';
}
