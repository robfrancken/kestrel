import type { EngineId, ObjectRef } from '@suite/contracts';
import { quoteIdentifier, type SqlDialect } from '@suite/sql-tools';

// Copy name / qualified name / quoted name (WP 2.1 item 5). The qualifier is the schema where the engine has
// schemas, else the database where it has several (DriverCapabilities, never engine ids); quoting is the dialect's.

const DIALECTS: readonly SqlDialect[] = ['postgres', 'mysql', 'mariadb', 'sqlite'];

export function dialectOf(engine: EngineId | null | undefined): SqlDialect {
  return DIALECTS.find((d) => d === engine) ?? 'generic';
}

export function objectNames(
  ref: ObjectRef,
  dialect: SqlDialect,
  qualifier: 'schema' | 'database' | null,
): { name: string; qualified: string; quoted: string } {
  const prefix = qualifier === 'schema' ? ref.schema : qualifier === 'database' ? ref.database : null;
  const parts = prefix ? [prefix, ref.name] : [ref.name];
  return {
    name: ref.name,
    qualified: parts.join('.'),
    quoted: parts.map((p) => quoteIdentifier(p, dialect)).join('.'),
  };
}
