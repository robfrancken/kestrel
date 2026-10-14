import {
  suiteError,
  type CellValue,
  type ColumnMeta,
  type ObjectRef,
  type SafetyOrigin,
  type StatementSummary,
} from '@suite/contracts';
import type { ExecuteOptions, ExecuteResult, SqlDialect } from '@suite/driver-api';
import { classify } from '@suite/sql-tools';

import type { InternalSessionKey, SafetyGate } from '#core/services';
import type { RuntimeConnectionManager } from '../connection-manager';
import type { RuntimeSession } from '../managed-session';

// Shared by table browsing, edits and structure changes: generated statements are summarized one by one (each is a
// whole statement, so it is classified as is rather than split), and run on the `browse` session.

/** One summary per generated statement, in order; the gate's token binds exactly these texts. */
export function summaries(statements: string[], dialect: SqlDialect): StatementSummary[] {
  return statements.map((sql, index) => ({
    index,
    sql,
    start: 0,
    end: sql.length,
    classification: classify(sql, dialect),
  }));
}

/** Passes app reads (browsing, re-selects) through the gate; the `app` origin never prompts. */
export async function checkAppReads(
  safety: SafetyGate,
  connectionId: string,
  sessionKey: InternalSessionKey,
  statements: StatementSummary[],
): Promise<void> {
  const gate = await safety.check({ connectionId, sessionKey, statements, origin: 'app' });
  if (!('allowed' in gate))
    throw suiteError('INTERNAL', 'The safety gate asked to confirm a read by the app');
}

/** The `browse` session on the ref's database (the default one when it has none). */
export function browseSession(
  connections: RuntimeConnectionManager,
  ref: ObjectRef,
): Promise<RuntimeSession> {
  const database = ref.database ?? connections.ready(ref.connectionId).defaultDatabase();
  return connections.session(ref.connectionId, 'browse', { database });
}

/** ExecuteOptions for a statement whose rows are collected in memory (small results only). */
export function collect(signal: AbortSignal = new AbortController().signal): {
  collected: { columns: ColumnMeta[] | null; rows: CellValue[][] };
  options: ExecuteOptions;
} {
  const collected: { columns: ColumnMeta[] | null; rows: CellValue[][] } = { columns: null, rows: [] };
  return {
    collected,
    options: {
      signal,
      batchSize: 1000,
      onColumns: (columns) => {
        collected.columns = columns;
      },
      onRows: (rows) => {
        collected.rows.push(...rows);
        return Promise.resolve();
      },
    },
  };
}

const locks = new WeakMap<RuntimeSession, Promise<unknown>>();

/**
 * Runs `task` alone on `session`: an edit commit or a structure apply holds the session from BEGIN to COMMIT, so
 * another one can't slip its statements into the transaction.
 */
export function exclusive<T>(session: RuntimeSession, task: () => Promise<T>): Promise<T> {
  const before = locks.get(session) ?? Promise.resolve();
  const run = before.then(task, task);
  locks.set(
    session,
    run.catch(() => undefined),
  );
  return run;
}

/** Runs one statement and keeps its rows (small results only). */
export async function runCollecting(
  session: RuntimeSession,
  sql: string,
  origin: SafetyOrigin,
  signal?: AbortSignal,
): Promise<{ result: ExecuteResult; columns: ColumnMeta[] | null; rows: CellValue[][] }> {
  const { collected, options } = collect(signal);
  const result = await session.execute(sql, { ...options, origin });
  return { result, columns: collected.columns, rows: collected.rows };
}

/** Ends a transaction that failed; the error that ended it is what the caller reports. */
export async function rollbackQuietly(session: RuntimeSession, origin: SafetyOrigin): Promise<void> {
  await runCollecting(session, 'ROLLBACK', origin).catch(() => undefined);
}
