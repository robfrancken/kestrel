import { PROCESS_QUERY_MAX_BYTES, type ServerProcess } from '@suite/contracts';

import { num, queryText, type CatalogSession, type TextRow } from '../introspect/catalog';
import { bestEffort } from './best-effort';

// DriverDescriptor.processList on MySQL and MariaDB (WP 5.10 plan §2.2). At most three statements:
// 1. the threads: MySQL reads performance_schema.processlist, which doesn't take the server mutex that
//    information_schema.PROCESSLIST and SHOW PROCESSLIST take, and falls back to information_schema when the account
//    may not read it, the server predates it (8.0.22) or performance_schema is off (the table is then empty, and it
//    always holds the calling thread). MariaDB has only information_schema.PROCESSLIST, with TIME_MS;
// 2. the open transactions (INNODB_TRX), which tell an idle session in a transaction from an idle one;
// 3. the blockers, only when a thread may be waiting on a lock: MySQL from performance_schema.data_lock_waits (row
//    locks) and metadata_locks (a PENDING lock against another thread's GRANTED one on the same object), MariaDB from
//    INNODB_LOCK_WAITS.
// Statements 2 and 3 are best effort: without PROCESS, or performance_schema, they leave the states and blockers
// they would have told.

/** One thread, its transaction and blockers, as the three statements give them. */
export interface MysqlProcessRow {
  id: string;
  user: string | null;
  /** `host:port` of the client, or `localhost` for a socket. */
  host: string | null;
  database: string | null;
  command: string | null;
  /** Milliseconds in the current state. */
  timeMs: number | null;
  /** What the thread is doing, in the server's words ("executing", "Waiting for table metadata lock"). */
  state: string | null;
  info: string | null;
  queryStartedAt: string | null;
  own: boolean;
  /** INNODB_TRX.trx_state of the thread's open transaction ("RUNNING", "LOCK WAIT"), null without one. */
  trxState: string | null;
  blockedBy: string[];
}

type Source = 'performance_schema.processlist' | 'information_schema.PROCESSLIST';

/**
 * The threads from `source`. MariaDB's TIME_MS counts milliseconds; elsewhere TIME counts seconds. INFO is read up to
 * one character past the byte cap: no more crosses the wire, and a longer query still reads as truncated.
 */
export function processesSql(source: Source, timeMs: boolean): string {
  return `SELECT p.ID, p.USER, p.HOST, p.DB, p.COMMAND, ${timeMs ? 'p.TIME_MS' : 'p.TIME * 1000'}, p.STATE,
  LEFT(p.INFO, ${PROCESS_QUERY_MAX_BYTES + 1}),
  IF(p.COMMAND IN ('Query', 'Execute'),
    DATE_FORMAT(UTC_TIMESTAMP() - INTERVAL p.TIME SECOND, '%Y-%m-%dT%H:%i:%sZ'), NULL),
  p.ID = CONNECTION_ID()
FROM ${source} p`;
}

export const TRANSACTIONS_SQL = 'SELECT trx_mysql_thread_id, trx_state FROM information_schema.INNODB_TRX';

/** Waiting thread, blocking thread, by processlist id. performance_schema's own thread ids are mapped through threads. */
export const MYSQL_BLOCKERS_SQL = `SELECT r.PROCESSLIST_ID, b.PROCESSLIST_ID
FROM performance_schema.data_lock_waits w
JOIN performance_schema.threads r ON r.THREAD_ID = w.REQUESTING_THREAD_ID
JOIN performance_schema.threads b ON b.THREAD_ID = w.BLOCKING_THREAD_ID
UNION
SELECT r.PROCESSLIST_ID, b.PROCESSLIST_ID
FROM performance_schema.metadata_locks p
JOIN performance_schema.metadata_locks g ON g.OBJECT_TYPE = p.OBJECT_TYPE
  AND g.OBJECT_SCHEMA <=> p.OBJECT_SCHEMA AND g.OBJECT_NAME <=> p.OBJECT_NAME
  AND g.LOCK_STATUS = 'GRANTED' AND g.OWNER_THREAD_ID <> p.OWNER_THREAD_ID
JOIN performance_schema.threads r ON r.THREAD_ID = p.OWNER_THREAD_ID
JOIN performance_schema.threads b ON b.THREAD_ID = g.OWNER_THREAD_ID
WHERE p.LOCK_STATUS = 'PENDING'`;

export const MARIADB_BLOCKERS_SQL = `SELECT r.trx_mysql_thread_id, b.trx_mysql_thread_id
FROM information_schema.INNODB_LOCK_WAITS w
JOIN information_schema.INNODB_TRX r ON r.trx_id = w.requesting_trx_id
JOIN information_schema.INNODB_TRX b ON b.trx_id = w.blocking_trx_id`;

const RUNNING = new Set(['Query', 'Execute']);
const BACKGROUND_COMMANDS = new Set([
  'Daemon',
  'Binlog Dump',
  'Binlog Dump GTID',
  'Slave_IO',
  'Slave_SQL',
  'Slave_worker',
]);
const BACKGROUND_USERS = new Set(['event_scheduler', 'system user']);
/** A thread state that waits on a lock: "Waiting for table metadata lock", "Waiting for global read lock", … */
const LOCK_STATE = /^Waiting for .*\block\b/i;

const mayWait = (row: Pick<MysqlProcessRow, 'trxState' | 'state'>): boolean =>
  row.trxState === 'LOCK WAIT' || LOCK_STATE.test(row.state ?? '');

function stateOf(row: MysqlProcessRow): ServerProcess['state'] {
  if (row.command === 'Sleep') return row.trxState === null ? 'idle' : 'idleInTransaction';
  if (row.command !== null && RUNNING.has(row.command))
    return row.blockedBy.length > 0 || mayWait(row) ? 'waiting' : 'active';
  return 'other';
}

/** `text` cut to at most `maxBytes` in UTF-8, on a character: encodeInto never writes part of one. */
function cutUtf8(text: string, maxBytes: number): string {
  if (text.length * 3 <= maxBytes) return text;
  const { read } = new TextEncoder().encodeInto(text, new Uint8Array(maxBytes));
  return text.slice(0, read);
}

export function toServerProcess(row: MysqlProcessRow): ServerProcess {
  const state = stateOf(row);
  const query = row.info === null ? null : cutUtf8(row.info, PROCESS_QUERY_MAX_BYTES);
  const timed = state === 'active' || state === 'waiting' || state === 'idleInTransaction';
  return {
    id: row.id,
    user: row.user,
    database: row.database,
    clientAddress: row.host || null,
    applicationName: null,
    state,
    query,
    queryTruncated: query !== row.info,
    // MySQL keeps no start time per thread; its ids only grow while the server runs.
    backendStartedAt: null,
    queryStartedAt: row.queryStartedAt,
    durationMs: timed && row.timeMs !== null ? Math.max(0, Math.round(row.timeMs)) : null,
    wait: row.state || null,
    blockedBy: row.blockedBy,
    background:
      (row.command !== null && BACKGROUND_COMMANDS.has(row.command)) ||
      (row.user !== null && BACKGROUND_USERS.has(row.user)),
    own: row.own,
  };
}

async function readThreads(session: CatalogSession): Promise<TextRow[]> {
  if (session.server.flavor === 'mariadb')
    return queryText(session, processesSql('information_schema.PROCESSLIST', true));
  const rows = await bestEffort(
    () => queryText(session, processesSql('performance_schema.processlist', false)),
    [],
  );
  return rows.length > 0 ? rows : queryText(session, processesSql('information_schema.PROCESSLIST', false));
}

/** Pairs of ids as the transaction and blocker statements give them, by their first id. */
function byFirst(rows: TextRow[]): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const [first, second] of rows) {
    if (!first || !second || first === second) continue;
    const seconds = map.get(first) ?? [];
    if (!seconds.includes(second)) seconds.push(second);
    map.set(first, seconds);
  }
  return map;
}

export async function listProcesses(session: CatalogSession): Promise<ServerProcess[]> {
  const threads = await readThreads(session);
  const transactions = new Map(
    (await bestEffort(() => queryText(session, TRANSACTIONS_SQL), [])).map(([id, state]) => [
      id,
      state ?? '',
    ]),
  );
  const rows: MysqlProcessRow[] = threads.map(
    ([id, user, host, database, command, timeMs, state, info, queryStartedAt, own]) => ({
      id: id ?? '',
      user: user ?? null,
      host: host ?? null,
      database: database ?? null,
      command: command ?? null,
      timeMs: num(timeMs),
      state: state ?? null,
      info: info ?? null,
      queryStartedAt: queryStartedAt ?? null,
      own: own === '1',
      trxState: transactions.get(id ?? '') ?? null,
      blockedBy: [],
    }),
  );
  if (rows.some(mayWait)) {
    const sql = session.server.flavor === 'mariadb' ? MARIADB_BLOCKERS_SQL : MYSQL_BLOCKERS_SQL;
    const blockers = byFirst(await bestEffort(() => queryText(session, sql), []));
    for (const row of rows) row.blockedBy = blockers.get(row.id) ?? [];
  }
  return rows.map(toServerProcess);
}
