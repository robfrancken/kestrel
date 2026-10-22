import type { ServerLock } from '@suite/contracts';

import { ref, relationKind, type Catalog } from '../introspect/catalog';

// DriverDescriptor.locks on Postgres (WP 5.10 plan §2.2): pg_locks. A relation's name resolves only in the session's
// own database (pg_class is per database), so a lock elsewhere carries no relation. Prepared transactions hold locks
// without a session and are left out.

/** One row of LOCKS_SQL, as `asJson` returns it. */
export interface PgLockRow {
  process_id: string;
  lock_type: string;
  mode: string;
  granted: boolean;
  schema: string | null;
  relation_name: string | null;
  relkind: string | null;
  is_partition: boolean | null;
}

export const LOCKS_SQL = `SELECT l.pid::text AS process_id, l.locktype AS lock_type, l.mode, l.granted,
  n.nspname AS schema, c.relname AS relation_name, c.relkind::text AS relkind, c.relispartition AS is_partition
FROM pg_locks l
LEFT JOIN pg_class c ON c.oid = l.relation
  AND l.database = (SELECT oid FROM pg_database WHERE datname = current_database())
LEFT JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE l.pid IS NOT NULL`;

export function toServerLock(row: PgLockRow, database: string): ServerLock {
  const kind = row.relkind === null ? null : relationKind(row.relkind, row.is_partition === true);
  return {
    processId: row.process_id,
    lockType: row.lock_type,
    mode: row.mode,
    granted: row.granted,
    relation:
      kind !== null && row.schema !== null && row.relation_name !== null
        ? ref(database, row.schema, row.relation_name, kind)
        : null,
  };
}

export async function listLocks(catalog: Catalog): Promise<ServerLock[]> {
  return (await catalog.rows<PgLockRow>(LOCKS_SQL)).map((row) => toServerLock(row, catalog.database));
}
