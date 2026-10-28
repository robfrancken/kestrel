import { randomUUID } from 'node:crypto';

import {
  isSuiteError,
  SMOKE_ERROR_CODE_MAX_LENGTH,
  type CellValue,
  type DeploySmokeCheck,
  type SuiteErrorCode,
  type SmokeSqlCheckResult,
} from '@suite/contracts';
import { reportStatement } from '@suite/driver-api';

import { runtimeInternals } from '#core/runtime/internals';
import { engineDialect } from '#core/runtime/safety';
import { readOnlyStatements } from '#core/runtime/session-read-only';
import { checkAppReads, summaries } from '#core/runtime/table/statements';
import type { CoreServices, OriginPort } from '#core/services';
import { blankResult, cellValue, sqlMatched, sqlRefusal } from './evaluate';

// Deploy Phase 4 plan §3.1.2 and review focus 1 (DEPLOY-38): a SQL smoke check, through the database connection linked
// to the deploy's Project environment. Anything but one read with no lock and no INTO is refused before it is sent
// (evaluate.ts); the statement then passes the safety gate as the app's own read (checkAppReads, as snapshots read),
// which never prompts, and runs on a job session made read-only first, in the same slot, so a reconnect between them
// can't lose the switch (review of #404's follow-ups), closed with a rollback after. An engine with no
// way to make a session read-only errors with `readOnlyUnavailable` rather than run without it. At most ROWS_READ rows
// are read; the result keeps how many came back, the first cell when it is a number or a boolean, whether the
// expectation matched, and an error's code: never text, and never an error's message.

export type SqlCheck = Extract<DeploySmokeCheck, { kind: 'sql' }>;

/** The rows a check reads at most: enough to count "some" and read the first cell. */
export const ROWS_READ = 100;

/** Errors that mean the database couldn't be reached as configured, rather than that the statement failed. */
const CONNECTION_CODES: ReadonlySet<SuiteErrorCode> = new Set<SuiteErrorCode>([
  'CONNECTION_REFUSED',
  'CONNECTION_TIMEOUT',
  'CONNECTION_LOST',
  'AUTH_FAILED',
  'TLS_ERROR',
  'DATABASE_NOT_FOUND',
  'SSH_CONNECT_FAILED',
  'SSH_AUTH_FAILED',
  'SSH_HOST_KEY_UNKNOWN',
  'SSH_HOST_KEY_MISMATCH',
  'SSH_TUNNEL_FAILED',
  'SSH_CONFIG_ERROR',
  'SECRET_UNAVAILABLE',
  'PROMPT_CANCELLED',
]);

const ERROR_CODE = /^[A-Za-z0-9_.-]+$/;

/** An error's SQLSTATE or engine code, else its own code, when it reads as one; never its message. */
function errorCodeOf(error: unknown): string | null {
  if (!isSuiteError(error)) return null;
  const code = error.engineCode ?? error.code;
  return code.length <= SMOKE_ERROR_CODE_MAX_LENGTH && ERROR_CODE.test(code) ? code : null;
}

/** A check that read rows, with what of them the result keeps. */
function readResult(check: SqlCheck, rows: CellValue[][], ms: number): SmokeSqlCheckResult {
  const matched = sqlMatched(check.expect, rows);
  return {
    id: check.id,
    name: check.name,
    kind: 'sql',
    status: matched ? 'passed' : 'failed',
    ms,
    reason: matched ? null : 'failed',
    rows: rows.length,
    value: cellValue(rows[0]?.[0]),
    matched,
    errorCode: null,
  };
}

/** A check that errored, with its code when it has one. */
function errorResult(
  check: SqlCheck,
  reason: 'connectionFailed' | 'refusedWrite' | 'failed',
  errorCode: string | null,
  ms: number,
): SmokeSqlCheckResult {
  return { ...blankResult(check, 'error', reason, ms), errorCode };
}

/**
 * Runs `check` on the environment's linked connection (`connectionId`; null when none is linked). Opens the connection
 * from `origin`'s window when it isn't open, and tells `opened`: with no window, a closed connection errors with
 * `connectionFailed`.
 */
export async function runSqlCheck(
  services: CoreServices,
  check: SqlCheck,
  connectionId: string | null,
  origin: OriginPort | null,
  signal: AbortSignal,
  opened: () => void = () => undefined,
): Promise<SmokeSqlCheckResult> {
  const started = Date.now();
  const ms = (): number => Date.now() - started;
  const config = connectionId === null ? null : services.store.connections.get(connectionId);
  if (config === null) return blankResult(check, 'error', 'notLinked', 0);
  if (sqlRefusal(check.sql, engineDialect(services.drivers, config.engine)))
    return blankResult(check, 'error', 'refusedWrite', 0);
  const readOnly = readOnlyStatements(config.engine)?.(true, false) ?? null;
  if (readOnly === null) return blankResult(check, 'error', 'readOnlyUnavailable', 0);

  const { connections } = runtimeInternals(services);
  try {
    if (!connections.info(config.id)) {
      if (origin === null) return errorResult(check, 'connectionFailed', null, ms());
      await connections.open(config.id, origin, signal);
      opened();
    }
  } catch (error) {
    return errorResult(check, 'connectionFailed', errorCodeOf(error), ms());
  }

  const key = `job:smoke:${randomUUID()}` as const;
  const rows: CellValue[][] = [];
  // Past ROWS_READ the statement is stopped: what it read is enough.
  const enough = new AbortController();
  const stop = (): void => enough.abort();
  signal.addEventListener('abort', stop, { once: true });
  try {
    const session = await connections.session(config.id, key, {});
    await checkAppReads(
      services.safety,
      config.id,
      key,
      summaries([check.sql], session.dialect().sqlToolsDialect),
    );
    await session.exclusive('app', async (driver, tools) => {
      for (const sql of readOnly) await tools.exec(sql, signal);
      try {
        await reportStatement(
          tools.opts,
          check.sql,
          () =>
            driver.execute(check.sql, {
              signal: enough.signal,
              batchSize: ROWS_READ,
              onColumns: () => undefined,
              onRows: (batch) => {
                rows.push(...batch.slice(0, ROWS_READ - rows.length));
                if (rows.length >= ROWS_READ) enough.abort();
                return Promise.resolve();
              },
            }),
          () => rows.length,
        );
      } catch (error) {
        if (!(enough.signal.aborted && !signal.aborted && rows.length >= ROWS_READ)) throw error;
      }
    });
    return readResult(check, rows, ms());
  } catch (error) {
    const code = isSuiteError(error) ? error.code : null;
    if (code === 'READ_ONLY_VIOLATION') return errorResult(check, 'refusedWrite', errorCodeOf(error), ms());
    if (code !== null && CONNECTION_CODES.has(code))
      return errorResult(check, 'connectionFailed', errorCodeOf(error), ms());
    return errorResult(check, 'failed', errorCodeOf(error), ms());
  } finally {
    signal.removeEventListener('abort', stop);
    await connections.closeSession(config.id, key, 'rollback').catch(() => undefined);
  }
}
