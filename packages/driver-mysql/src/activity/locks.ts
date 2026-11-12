import { LOCKS_MAX, type ServerLock } from '@suite/contracts';

import { queryText, refIn, SYSTEM_DATABASES, type CatalogSession, type TextRow } from '../introspect/catalog';

// DriverDescriptor.locks on MySQL and MariaDB (WP 5.10 plan §2.2). MySQL: InnoDB's data locks and the metadata locks
// from performance_schema, two statements so neither mixes the other's collations; a lock is named by the thread's
// processlist id, and server threads without one are left out. MariaDB: InnoDB's locks in a wait (INNODB_LOCKS lists
// only locks that wait or block), with the table as InnoDB quotes it. A table in a system database carries no
// relation: the explorer doesn't show it. Each statement reads one lock past the cap, so the list still says it was
// cut, without a busy server's every lock crossing the wire.

/** One more than the list holds. */
const LIMIT = `LIMIT ${LOCKS_MAX + 1}`;

const MYSQL_DATA_LOCKS_SQL = `SELECT t.PROCESSLIST_ID, l.LOCK_TYPE, l.LOCK_MODE, l.LOCK_STATUS = 'GRANTED',
  l.OBJECT_SCHEMA, l.OBJECT_NAME
FROM performance_schema.data_locks l
JOIN performance_schema.threads t ON t.THREAD_ID = l.THREAD_ID
WHERE t.PROCESSLIST_ID IS NOT NULL
${LIMIT}`;

const MYSQL_METADATA_LOCKS_SQL = `SELECT t.PROCESSLIST_ID, m.OBJECT_TYPE, m.LOCK_TYPE, m.LOCK_STATUS,
  m.OBJECT_SCHEMA, m.OBJECT_NAME
FROM performance_schema.metadata_locks m
JOIN performance_schema.threads t ON t.THREAD_ID = m.OWNER_THREAD_ID
WHERE t.PROCESSLIST_ID IS NOT NULL AND m.LOCK_STATUS IN ('GRANTED', 'PENDING')
${LIMIT}`;

const MARIADB_LOCKS_SQL = `SELECT t.trx_mysql_thread_id, l.lock_type, l.lock_mode,
  NOT EXISTS (SELECT 1 FROM information_schema.INNODB_LOCK_WAITS w WHERE w.requested_lock_id = l.lock_id),
  l.lock_table
FROM information_schema.INNODB_LOCKS l
JOIN information_schema.INNODB_TRX t ON t.trx_id = l.lock_trx_id
${LIMIT}`;

/** A table lock's relation: a table outside the system databases. */
function relationOf(database: string | null, name: string | null): ServerLock['relation'] {
  if (!database || !name || SYSTEM_DATABASES.has(database)) return null;
  return refIn(database, name, 'table');
}

/** `db`.`table` as InnoDB writes lock_table, with doubled backticks inside the names. */
function quotedTable(text: string | null): [string, string] | null {
  const match = /^`((?:[^`]|``)*)`\.`((?:[^`]|``)*)`$/.exec(text ?? '');
  const unquote = (name: string | undefined): string => (name ?? '').replace(/``/g, '`');
  return match ? [unquote(match[1]), unquote(match[2])] : null;
}

const dataLock = ([id, type, mode, granted, database, name]: TextRow): ServerLock => ({
  processId: id ?? '',
  lockType: type ?? '',
  mode: mode ?? '',
  granted: granted === '1',
  relation: relationOf(database ?? null, name ?? null),
});

const metadataLock = ([id, objectType, mode, status, database, name]: TextRow): ServerLock => ({
  processId: id ?? '',
  lockType: `METADATA ${objectType ?? ''}`.trim(),
  mode: mode ?? '',
  granted: status === 'GRANTED',
  relation: objectType === 'TABLE' ? relationOf(database ?? null, name ?? null) : null,
});

const innodbLock = ([id, type, mode, granted, table]: TextRow): ServerLock =>
  dataLock([
    id ?? null,
    type ?? null,
    mode ?? null,
    granted ?? null,
    ...(quotedTable(table ?? null) ?? [null, null]),
  ]);

export async function listLocks(session: CatalogSession): Promise<ServerLock[]> {
  if (session.server.flavor === 'mariadb')
    return (await queryText(session, MARIADB_LOCKS_SQL)).map(innodbLock);
  const data = (await queryText(session, MYSQL_DATA_LOCKS_SQL)).map(dataLock);
  const metadata = (await queryText(session, MYSQL_METADATA_LOCKS_SQL)).map(metadataLock);
  return [...data, ...metadata];
}
