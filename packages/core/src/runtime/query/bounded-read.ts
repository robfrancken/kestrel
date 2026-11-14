import { randomUUID } from 'node:crypto';

import { suiteError, type CellValue, type ColumnMeta, type SafetyOrigin } from '@suite/contracts';
import { reportStatement, type DriverSession } from '@suite/driver-api';
import type { SqlDialect } from '@suite/sql-tools';

import { runtimeInternals } from '#core/runtime/internals';
import { transactionsOff } from '../capabilities';
import { asSuiteError, type RuntimeSession, type SlotTools } from '#core/runtime/managed-session';
import type { CoreServices, InternalSessionKey } from '#core/services';
import { stopCall } from './cancel';

// WP 5.18 plan §2 item 7 and §3.2.1: one read on a job session of its own, which deploy's smoke checks and the MCP
// bridge share. The session is made read-only, and the statement runs, in one exclusive slot, so a reconnect between
// them can't lose the switch; the session is closed with a rollback after, so nothing it did survives the call. The
// gate's check runs on the session's own dialect first. Rows are mapped as they arrive and kept up to `maxRows`, and
// up to `maxBytes` of their JSON; past either the statement is stopped, and `truncated` says which cut. Past
// `timeoutMs`, or when the caller stops it, it is cancelled on the server too (MySQL's KILL QUERY), and the read fails
// with TIMEOUT or CANCELLED. The MCP bridge's writes (plan §3.2.5) take the same job session through `onJobSession`,
// with no read-only switch and no caps, in a transaction of their own (security review of #441): BEGIN, the statement,
// and COMMIT only if nothing stopped the call and `commitIf` still allows it. A driver can run a statement to its end
// after the abort (MySQL's autocommit, a Postgres RETURNING read past its first batch), so the closing rollback is
// what undoes a write that was stopped.

/** The gate's check of the statement, as the session's dialect reads it; it throws to refuse. */
export type ReadCheck = (sql: string, dialect: SqlDialect, sessionKey: InternalSessionKey) => Promise<void>;

/** Integration tests only: lets the statement past the core's checks, to show what the session alone stops. */
export const allowAll: ReadCheck = () => Promise.resolve();

/** One statement on a job session of its own: what boundedRead and the bridge's writes share. */
export interface JobStatementOptions {
  connectionId: string;
  /** The database to run in; the connection's default when absent. */
  database?: string | null;
  sql: string;
  origin: SafetyOrigin;
  /** Named on the console entries (origin `mcp`). */
  agent?: string;
  /** The session key's middle part: `job:<job>:<uuid>`. */
  job: string;
  check: ReadCheck;
  /** The statements that make the session read-only, run first in the statement's slot; none for a write. */
  readOnly: readonly string[];
  /**
   * A write's: the statement runs after BEGIN, and COMMIT is sent only when the call wasn't stopped and this doesn't
   * throw; otherwise the closing rollback undoes it, and the call fails with what it threw.
   */
  commitIf?: () => void;
  timeoutMs?: number;
  signal: AbortSignal;
}

export interface BoundedReadOptions<T> extends JobStatementOptions {
  maxRows: number;
  /** The kept rows' JSON, at most. */
  maxBytes?: number;
  /** Each cell as it is kept; `column` is its column's index. */
  cell: (value: CellValue, column: number, columns: readonly ColumnMeta[]) => T;
}

export interface BoundedRows<T> {
  columns: ColumnMeta[];
  rows: T[][];
  truncated: { rows: boolean; bytes: boolean };
  ms: number;
}

const encoder = new TextEncoder();
const jsonBytes = (value: unknown): number => encoder.encode(JSON.stringify(value)).length;

/**
 * Opens a job session of its own, runs the gate's `check` on its dialect, then `run` in one exclusive slot after the
 * `readOnly` statements (inside BEGIN and COMMIT with `commitIf`), and closes the session with a rollback. `stop`
 * aborts with the caller's signal and at `timeoutMs`, each of which also cancels the statement on the server; past
 * `timeoutMs` the call fails with TIMEOUT. `run` passes its signal to the driver, and may abort it itself.
 */
export async function onJobSession<R>(
  services: CoreServices,
  options: JobStatementOptions,
  run: (driver: DriverSession, tools: SlotTools, stop: AbortController) => Promise<R>,
): Promise<R> {
  const { connections } = runtimeInternals(services);
  const key: InternalSessionKey = `job:${options.job}:${randomUUID()}`;
  const stop = new AbortController();
  const abort = (): void => stop.abort();
  let session: RuntimeSession | null = null;
  let onDriver: (() => boolean) | null = null;
  let timedOut = false;
  /** Set once COMMIT is on its way: a cancel then would only make the answer wrong, not undo the write. */
  let committing = false;
  const cancel = (): void => {
    if (committing) return;
    if (session === null) return abort();
    void stopCall({ connections, logger: services.logger }, session, onDriver, abort);
  };
  options.signal.addEventListener('abort', cancel, { once: true });
  const stopped = (): boolean => timedOut || options.signal.aborted || stop.signal.aborted;
  try {
    session = await connections.session(options.connectionId, key, {
      ...(options.database === undefined ? {} : { database: options.database }),
    });
    await options.check(options.sql, session.dialect().sqlToolsDialect, key);
    const timer =
      options.timeoutMs === undefined
        ? null
        : setTimeout(() => {
            if (committing) return;
            timedOut = true;
            cancel();
          }, options.timeoutMs);
    try {
      return await session.exclusive(
        options.origin,
        async (driver, tools) => {
          // Cancelled while the session opened, the check ran or the slot was busy: nothing is sent (review of #433).
          if (options.signal.aborted) throw suiteError('CANCELLED', 'Cancelled');
          for (const sql of options.readOnly) await tools.exec(sql, options.signal);
          const { commitIf } = options;
          if (commitIf === undefined) return run(driver, tools, stop);
          // Callers refuse writes on such an engine first (WP 5.5 plan §2.11): BEGIN is never sent to one.
          if (transactionsOff(connections.ready(options.connectionId).capabilities))
            throw suiteError('UNSUPPORTED', 'This engine has no transactions, so a write can’t run in one');
          await tools.exec('BEGIN', stop.signal);
          const result = await run(driver, tools, stop);
          // Stopped while it ran, though the driver may have run it to the end: the closing rollback undoes it.
          if (stopped()) throw suiteError('CANCELLED', 'Cancelled');
          commitIf();
          committing = true;
          await tools.exec('COMMIT', new AbortController().signal);
          return result;
        },
        {
          onStart: (slotDriver) => (onDriver = slotDriver),
          ...(options.agent === undefined ? {} : { agent: options.agent }),
        },
      );
    } finally {
      if (timer) clearTimeout(timer);
    }
  } catch (error) {
    if (timedOut)
      throw suiteError(
        'TIMEOUT',
        `The statement ran longer than ${Math.round((options.timeoutMs ?? 0) / 1000)} s`,
      );
    if (options.signal.aborted) throw suiteError('CANCELLED', 'Cancelled');
    throw asSuiteError(error);
  } finally {
    options.signal.removeEventListener('abort', cancel);
    await connections.closeSession(options.connectionId, key, 'rollback').catch(() => undefined);
  }
}

export async function boundedRead<T>(
  services: CoreServices,
  options: BoundedReadOptions<T>,
): Promise<BoundedRows<T>> {
  const started = Date.now();
  const maxBytes = options.maxBytes ?? Infinity;
  let columns: ColumnMeta[] = [];
  const rows: T[][] = [];
  const truncated = { rows: false, bytes: false };
  /** The kept rows' JSON so far: `[`, `]` and a comma between rows. */
  let bytes = 2;
  // Past the caps the statement is stopped: what it read is the answer.
  await onJobSession(services, options, async (driver, tools, enough) => {
    const keep = (batch: CellValue[][]): void => {
      for (const raw of batch) {
        if (rows.length >= options.maxRows) {
          truncated.rows = true;
          break;
        }
        const row = raw.map((value, column) => options.cell(value, column, columns));
        const size = jsonBytes(row) + (rows.length > 0 ? 1 : 0);
        if (bytes + size > maxBytes) {
          truncated.bytes = true;
          break;
        }
        rows.push(row);
        bytes += size;
      }
      if (truncated.rows || truncated.bytes) enough.abort();
    };
    try {
      await reportStatement(
        tools.opts,
        options.sql,
        () =>
          driver.execute(options.sql, {
            signal: enough.signal,
            batchSize: Math.min(options.maxRows + 1, 500),
            onColumns: (meta) => (columns = meta),
            onRows: (batch) => {
              keep(batch);
              return Promise.resolve();
            },
          }),
        () => rows.length,
      );
    } catch (error) {
      // Stopped at a cap: what was kept is the answer.
      if (!(enough.signal.aborted && (truncated.rows || truncated.bytes))) throw error;
    }
  });
  return { columns, rows, truncated, ms: Date.now() - started };
}
