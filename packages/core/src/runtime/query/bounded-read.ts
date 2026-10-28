import { randomUUID } from 'node:crypto';

import { suiteError, type CellValue, type ColumnMeta, type SafetyOrigin } from '@suite/contracts';
import { reportStatement } from '@suite/driver-api';
import type { SqlDialect } from '@suite/sql-tools';

import { runtimeInternals } from '#core/runtime/internals';
import { asSuiteError } from '#core/runtime/managed-session';
import type { CoreServices, InternalSessionKey } from '#core/services';
import { stopCall } from './cancel';

// WP 5.18 plan §2 item 7 and §3.2.1: one read on a job session of its own, which deploy's smoke checks and the MCP
// bridge share. The session is made read-only, and the statement runs, in one exclusive slot, so a reconnect between
// them can't lose the switch; the session is closed with a rollback after, so nothing it did survives the call. The
// gate's check runs on the session's own dialect first. Rows are mapped as they arrive and kept up to `maxRows`, and
// up to `maxBytes` of their JSON; past either the statement is stopped, and `truncated` says which cut. Past
// `timeoutMs` it is cancelled on the server and the read fails with TIMEOUT.

/** The gate's check of the statement, as the session's dialect reads it; it throws to refuse. */
export type ReadCheck = (sql: string, dialect: SqlDialect, sessionKey: InternalSessionKey) => Promise<void>;

/** Integration tests only: lets the statement past the core's checks, to show what the session alone stops. */
export const allowAll: ReadCheck = () => Promise.resolve();

export interface BoundedReadOptions<T> {
  connectionId: string;
  /** The database to read in; the connection's default when absent. */
  database?: string | null;
  sql: string;
  origin: SafetyOrigin;
  /** Named on the console entries (origin `mcp`). */
  agent?: string;
  /** The session key's middle part: `job:<job>:<uuid>`. */
  job: string;
  check: ReadCheck;
  /** The statements that make the session read-only, run first in the statement's slot. */
  readOnly: readonly string[];
  maxRows: number;
  /** The kept rows' JSON, at most. */
  maxBytes?: number;
  timeoutMs?: number;
  /** Each cell as it is kept; `column` is its column's index. */
  cell: (value: CellValue, column: number, columns: readonly ColumnMeta[]) => T;
  signal: AbortSignal;
}

export interface BoundedRows<T> {
  columns: ColumnMeta[];
  rows: T[][];
  truncated: { rows: boolean; bytes: boolean };
  ms: number;
}

const encoder = new TextEncoder();
const jsonBytes = (value: unknown): number => encoder.encode(JSON.stringify(value)).length;

export async function boundedRead<T>(
  services: CoreServices,
  options: BoundedReadOptions<T>,
): Promise<BoundedRows<T>> {
  const started = Date.now();
  const { connections } = runtimeInternals(services);
  const key: InternalSessionKey = `job:${options.job}:${randomUUID()}`;
  const maxBytes = options.maxBytes ?? Infinity;
  let columns: ColumnMeta[] = [];
  const rows: T[][] = [];
  const truncated = { rows: false, bytes: false };
  /** The kept rows' JSON so far: `[`, `]` and a comma between rows. */
  let bytes = 2;
  // Past the caps the statement is stopped: what it read is the answer.
  const enough = new AbortController();
  const stop = (): void => enough.abort();
  options.signal.addEventListener('abort', stop, { once: true });
  let onDriver: (() => boolean) | null = null;
  let timedOut = false;
  try {
    const session = await connections.session(options.connectionId, key, {
      ...(options.database === undefined ? {} : { database: options.database }),
    });
    await options.check(options.sql, session.dialect().sqlToolsDialect, key);
    const timer =
      options.timeoutMs === undefined
        ? null
        : setTimeout(() => {
            timedOut = true;
            void stopCall({ connections, logger: services.logger }, session, onDriver, stop);
          }, options.timeoutMs);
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
      await session.exclusive(
        options.origin,
        async (driver, tools) => {
          // Cancelled while the session opened, the check ran or the slot was busy: nothing is sent (review of #433).
          if (options.signal.aborted) throw suiteError('CANCELLED', 'Cancelled');
          for (const sql of options.readOnly) await tools.exec(sql, options.signal);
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
        },
        {
          onStart: (slotDriver) => (onDriver = slotDriver),
          ...(options.agent === undefined ? {} : { agent: options.agent }),
        },
      );
    } finally {
      if (timer) clearTimeout(timer);
    }
    return { columns, rows, truncated, ms: Date.now() - started };
  } catch (error) {
    if (timedOut)
      throw suiteError(
        'TIMEOUT',
        `The statement ran longer than ${Math.round((options.timeoutMs ?? 0) / 1000)} s`,
      );
    if (options.signal.aborted) throw suiteError('CANCELLED', 'Cancelled');
    throw asSuiteError(error);
  } finally {
    options.signal.removeEventListener('abort', stop);
    await connections.closeSession(options.connectionId, key, 'rollback').catch(() => undefined);
  }
}
