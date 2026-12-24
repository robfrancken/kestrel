import {
  suiteError,
  SuiteErrorException,
  toSuiteError,
  type CellValue,
  type ColumnMeta,
  type ObjectRef,
  type SafetyOrigin,
  type StatementSummary,
} from '@suite/contracts';
import type { ExecuteOptions, ExecuteResult, SqlDialect } from '@suite/driver-api';
import { classify } from '@suite/sql-tools';

import type { ConsoleEntryText, InternalSessionKey, SafetyGate } from '#core/services';
import type { RuntimeConnectionManager } from '../connection-manager';
import { inTransaction, type RuntimeSession } from '../managed-session';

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

/**
 * Runs one statement and keeps its rows (small results only). `shown` is how its console entry shows it, when that
 * isn't the statement itself (WP 5.11: display text with passwords masked, and a redacted error).
 */
export async function runCollecting(
  session: RuntimeSession,
  sql: string,
  origin: SafetyOrigin,
  signal?: AbortSignal,
  shown?: ConsoleEntryText,
): Promise<{ result: ExecuteResult; columns: ColumnMeta[] | null; rows: CellValue[][] }> {
  const { collected, options } = collect(signal);
  const result = await session.execute(sql, {
    ...options,
    origin,
    ...(shown ? { consoleEntry: shown } : {}),
  });
  return { result, columns: collected.columns, rows: collected.rows };
}

/** One statement of a script, and how its console entry shows it when that isn't the statement itself. */
export interface ScriptStatement {
  sql: string;
  shown?: ConsoleEntryText;
}

/** Where a script that manages its own transaction commits it: the index of its last COMMIT, or -1. */
const ownCommit = (statements: readonly ScriptStatement[]): number =>
  statements.findLastIndex((statement) => /^\s*COMMIT\b/i.test(statement.sql));

/**
 * Runs a script on `session` (structure.apply, WP 5.11's users.apply): in one transaction when `transactional`,
 * otherwise one statement at a time. On a failure an open transaction is rolled back, and the call rejects with
 * `data.executedStatements`: none in a transaction, otherwise those that ran. Resolves with the statements run.
 *
 * A script run one at a time may manage its own transaction: a SQLite rebuild changes a setting before its BEGIN
 * (PRAGMA foreign_keys = OFF) and restores it after its COMMIT (hunt 8 F3). When it fails before that COMMIT, the
 * statements after the COMMIT still run, so the session is left as the script would have left it, and none of the
 * script stays applied.
 */
export async function runScript(
  session: RuntimeSession,
  statements: readonly ScriptStatement[],
  opts: { transactional: boolean; origin: SafetyOrigin; signal?: AbortSignal },
): Promise<number> {
  const { transactional, origin, signal } = opts;
  const commitAt = transactional ? -1 : ownCommit(statements);
  let executed = 0;
  try {
    if (transactional) await runCollecting(session, 'BEGIN', origin);
    for (const statement of statements) {
      await runCollecting(session, statement.sql, origin, signal, statement.shown);
      executed += 1;
    }
    if (transactional) await runCollecting(session, 'COMMIT', origin);
    return statements.length;
  } catch (error) {
    if (transactional || inTransaction(session.state().transaction)) await rollbackQuietly(session, origin);
    if (transactional) executed = 0;
    else if (executed < commitAt) {
      // The trailing statements only undo the script's own setup: each is tried, whatever the others do.
      for (const statement of statements.slice(commitAt + 1))
        await runCollecting(session, statement.sql, origin, undefined, statement.shown).catch(
          () => undefined,
        );
      executed = 0;
    }
    const failure = toSuiteError(error);
    throw new SuiteErrorException({ ...failure, data: { ...failure.data, executedStatements: executed } });
  }
}

/** Ends a transaction that failed; the error that ended it is what the caller reports. */
export async function rollbackQuietly(session: RuntimeSession, origin: SafetyOrigin): Promise<void> {
  await runCollecting(session, 'ROLLBACK', origin).catch(() => undefined);
}
