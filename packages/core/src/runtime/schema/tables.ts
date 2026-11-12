import { suiteError, type ObjectRef, type TableStructure } from '@suite/contracts';

import type { RuntimeSession } from '../managed-session';

// readTables (WP 5.8 plan §2.2): many tables of one scope on the connection's `meta` session. With
// Introspector.tables (WP 5.12) that is one queue slot and a fixed number of catalog statements however many tables
// there are; without it, when it fails, or for a ref the bulk answer doesn't hold as a table, table() reads each one.
// Every catalog statement is a console entry with origin `app` (SQL-12). schema.tables and schema diff's loader both
// read through it.

const dotted = (schema: string | null, name: string): string => (schema ? `${schema}.${name}` : name);

/** A bulk result's key: a scope without a schema may hold tables of the same name in different schemas. */
const keyOf = (ref: { schema: string | null; name: string }): string =>
  `${ref.schema ?? ''}\u0000${ref.name}`;

/** The structures of `refs`, in their order. The signal is checked before, between and after the catalog reads. */
export async function readTables(
  session: RuntimeSession,
  scope: { database: string | null; schema: string | null },
  refs: readonly ObjectRef[],
  signal: AbortSignal,
): Promise<TableStructure[]> {
  const checkAborted = (): void => {
    if (signal.aborted) throw suiteError('CANCELLED', 'Cancelled');
  };
  checkAborted();
  if (refs.length === 0) return [];
  const bulk = new Map<string, TableStructure>();
  if (session.driver.introspector.tables !== undefined) {
    // A failed bulk read (one broken object can fail it) leaves every ref to table(), which fails only for that one.
    const all = await session
      .exclusive(
        'app',
        (driver, { opts }) => driver.introspector.tables?.(scope, opts) ?? Promise.resolve([]),
      )
      .catch((): TableStructure[] => []);
    for (const table of all) if (table.ref.kind === 'table') bulk.set(keyOf(table.ref), table);
  }
  const tables: TableStructure[] = [];
  for (const ref of refs) {
    checkAborted();
    const found = ref.kind === 'table' ? bulk.get(keyOf(ref)) : undefined;
    tables.push(
      found ??
        (await session.introspect(`Structure of ${dotted(ref.schema, ref.name)}`, (i) =>
          i.table({ ...ref, connectionId: '' }),
        )),
    );
  }
  checkAborted();
  return tables;
}
