import type { EngineId, ImportTarget, ObjectRef } from '@suite/contracts';
import { quoteIdentifier } from '@suite/sql-tools';

import { dialectOf } from '#app/shared/dialect';
import type { FeatureContext } from '#app/shell/types';

// The SQL a CSV import runs, for its review step (SAFE-5, C2 gap 3): the new table's CREATE statements from
// structure.preview (the same dialect call the core makes), then the batched INSERT the core sends, as the safety
// gate sees it: `INSERT INTO <table> (<columns>) VALUES (…)`.

/** Engines whose tables are named in their database, as their dialects qualify them. */
const IN_DATABASE: ReadonlySet<EngineId> = new Set(['mysql', 'mariadb', 'clickhouse']);

/**
 * The table name as each engine's dialect qualifies it (database for MySQL and ClickHouse, schema for Postgres and SQL
 * Server).
 */
export function qualifiedName(
  engine: EngineId,
  ref: Pick<ObjectRef, 'database' | 'schema' | 'name'>,
): string {
  const dialect = dialectOf(engine);
  const quote = (name: string): string => quoteIdentifier(name, dialect);
  if (IN_DATABASE.has(engine))
    return ref.database ? `${quote(ref.database)}.${quote(ref.name)}` : quote(ref.name);
  if ((engine === 'postgres' || engine === 'sqlserver') && ref.schema !== null)
    return `${quote(ref.schema)}.${quote(ref.name)}`;
  return quote(ref.name);
}

export async function importStatements(
  ctx: FeatureContext,
  engine: EngineId,
  connectionId: string,
  target: ImportTarget,
  columns: readonly string[],
): Promise<string[]> {
  const ref = target.kind === 'existing' ? target.ref : target.table;
  const create =
    target.kind === 'new'
      ? (
          await ctx.core.structure.preview({
            connectionId,
            database: target.table.database,
            op: { kind: 'createTable', table: target.table },
          })
        ).statements
      : [];
  const list = columns.map((c) => quoteIdentifier(c, dialectOf(engine))).join(', ');
  return [...create, `INSERT INTO ${qualifiedName(engine, ref)} (${list}) VALUES (…)`];
}
