import type { SqlDialect } from './types';

// The SQL dialect an engine writes (WP 5.7), where no driver is at hand to say: the app's features, the core's
// fallback and the mock all take it from here. A dialect's own id names its engine; libSQL writes SQLite's SQL.

/** Each dialect's own engine: adding a dialect without its engine here fails to type-check. */
const OWN: Record<Exclude<SqlDialect, 'generic'>, SqlDialect> = {
  postgres: 'postgres',
  mysql: 'mysql',
  mariadb: 'mariadb',
  sqlite: 'sqlite',
  duckdb: 'duckdb',
};

/** Engines that write another engine's SQL. */
const ALIASES: Readonly<Record<string, SqlDialect>> = { libsql: 'sqlite' };

const BY_ENGINE: ReadonlyMap<string, SqlDialect> = new Map(Object.entries({ ...OWN, ...ALIASES }));

/** The dialect `engine` writes; `generic` for any other engine, and for none. */
export function dialectOfEngine(engine: string | null | undefined): SqlDialect {
  return (engine == null ? undefined : BY_ENGINE.get(engine)) ?? 'generic';
}
