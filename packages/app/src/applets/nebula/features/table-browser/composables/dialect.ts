import type { SqlDialect } from '@suite/sql-tools';

// The SQL editor dialect for a connection's engine (read-only previews).
export function dialectOf(engine: string | null): SqlDialect {
  const known: readonly SqlDialect[] = ['postgres', 'mysql', 'mariadb', 'sqlite'];
  return known.find((dialect) => dialect === engine) ?? 'generic';
}
