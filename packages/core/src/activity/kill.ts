import { createHash, randomUUID } from 'node:crypto';

import {
  KILL_QUERY_PREVIEW_MAX,
  suiteError,
  toSuiteError,
  type CellValue,
  type ConfirmationRequired,
  type KillMode,
  type KillTarget,
  type ServerProcess,
  type StatementSummary,
} from '@suite/contracts';
import type { DriverSession } from '@suite/driver-api';

import { notOpenError, type ConnectionRuntime } from '#core/runtime/connection-runtime';
import { asSuiteError } from '#core/runtime/managed-session';
import { summarize } from '#core/runtime/safety';
import { listedStart } from './listed';
import { readProcesses } from './list';
import { declares, noActivity, processGone, type ActivityDeps } from './methods';

// activity.kill (WP 5.10 plan §2.5–§2.6). Only a session the core listed for this connection, still that session
// (a pid can be reused), and never one of the connection's own. The statement is the driver's (Dialect.kill); the
// core classifies it itself, since the classifier can't judge a function call or KILL: cancelling a query is a write,
// ending a session destructive (`dataLoss`: its open transaction is rolled back). The gate decides it under origin
// `admin` as it decides `structure`, and its confirmation names the target. The confirmation is bound to the target's
// identity, its id and backend start, through the gate's session key, so a token issued for one session never ends
// another that took its pid (review of #198). It runs on a short-lived connection of its own, opened as every session
// is (the connection's startup SQL included), bounded by KILL_TIMEOUT_MS, and is recorded once in the console log.

/** How long the kill's own connection and statement may take together. */
export const KILL_TIMEOUT_MS = 10_000;

/** The session key the kill's console entry carries: the connection's own housekeeping session. */
const CONSOLE_KEY = 'meta';

/**
 * The session key a kill's confirmation is bound to, and its own connection opens under: the target's id and backend
 * start, so the token can't end a session that later took the same id. No window session has it, so query.run can't
 * redeem the token either.
 */
export const targetKey = (process: Pick<ServerProcess, 'id' | 'backendStartedAt'>): `job:kill:${string}` =>
  `job:kill:${createHash('sha256')
    .update(JSON.stringify([process.id, process.backendStartedAt]))
    .digest('hex')
    .slice(0, 24)}`;

export interface KillParams {
  connectionId: string;
  processId: string;
  mode: KillMode;
  confirmationToken?: string;
}

const notListed = () =>
  suiteError('INVALID_INPUT', 'That session is not in the list this connection showed.', {
    hint: 'Refresh the list, then try again.',
    data: { reason: 'notListed' },
  });

const ownSession = () =>
  suiteError('INVALID_INPUT', 'This is one of the sessions this connection uses itself.', {
    hint: 'Cancel its query from its own tab instead.',
    data: { reason: 'ownSession' },
  });

/** The one kill statement, classified as what it does: a cancel writes, ending a session loses its open work. */
export function killSummary(statements: StatementSummary[], mode: KillMode): StatementSummary {
  const [statement] = statements;
  if (!statement || statements.length !== 1)
    throw suiteError('INTERNAL', "The driver's kill statement isn't one statement.");
  const destructive = mode === 'connection';
  return {
    ...statement,
    classification: {
      ...statement.classification,
      kind: 'write',
      destructive,
      reasons: destructive ? ['dataLoss'] : [],
    },
  };
}

/** The session the confirmation names, its query cut to KILL_QUERY_PREVIEW_MAX characters, never mid-pair. */
export function killTargetOf(process: ServerProcess): KillTarget {
  let query = process.query;
  if (query !== null && query.length > KILL_QUERY_PREVIEW_MAX) {
    query = query.slice(0, KILL_QUERY_PREVIEW_MAX);
    if (/[\uD800-\uDBFF]$/.test(query)) query = query.slice(0, -1);
  }
  return {
    id: process.id,
    user: process.user,
    database: process.database,
    query,
    queryTruncated: process.queryTruncated || query !== process.query,
  };
}

export async function killProcess(
  deps: ActivityDeps,
  params: KillParams,
  signal: AbortSignal,
): Promise<{ status: 'done' } | ConfirmationRequired> {
  const { connectionId, processId, mode } = params;
  const runtime = deps.connections.ready(connectionId);
  const dialect = runtime.dialect();
  if (!dialect.kill || !declares(runtime, 'killProcess')) throw noActivity(runtime);

  const listed = listedStart(runtime, processId);
  if (listed === null) throw notListed();
  const process = (await readProcesses(deps, runtime, signal)).find((found) => found.id === processId);
  if (!process || process.backendStartedAt !== listed.backendStartedAt) throw processGone();
  if (process.own) throw ownSession();

  // The start as the core listed it: a dialect that can binds it, so the kill never ends a session that took the id.
  const sql = dialect.kill({ processId, mode, backendStartedAt: process.backendStartedAt });
  const statement = killSummary(summarize(sql, dialect.sqlToolsDialect), mode);
  const key = targetKey(process);
  const gate = await deps.safety.check({
    connectionId,
    sessionKey: key,
    statements: [statement],
    origin: 'admin',
    ...(params.confirmationToken === undefined ? {} : { confirmationToken: params.confirmationToken }),
  });
  if ('status' in gate) return { ...gate, process: killTargetOf(process) };

  await runKill(deps, runtime, { sql: statement.sql, key, mode }, signal);
  return { status: 'done' };
}

/**
 * Runs the kill on a connection of its own, opened as every session is (credentials, the connection's startup SQL),
 * closed afterwards, and records it. One row whose first cell is `false` (Postgres, for a pid that is no longer a
 * backend) means nothing was killed.
 */
async function runKill(
  deps: ActivityDeps,
  runtime: ConnectionRuntime,
  kill: { sql: string; key: `job:kill:${string}`; mode: KillMode },
  signal: AbortSignal,
): Promise<void> {
  const { sql, key, mode } = kill;
  const connector = runtime.connector;
  if (!connector) throw notOpenError(runtime.connectionId);
  const controller = new AbortController();
  let timedOut = false;
  const stop = (): void => controller.abort();
  signal.addEventListener('abort', stop, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    stop();
  }, KILL_TIMEOUT_MS);
  const startedAt = new Date();
  let aux: DriverSession | null = null;
  let answer: CellValue | undefined;
  let failure: Error | null = null;
  try {
    if (signal.aborted) throw suiteError('CANCELLED', 'Cancelled');
    aux = await connector.openSession(key, runtime.defaultDatabase(), controller.signal);
    await aux.execute(sql, {
      signal: controller.signal,
      batchSize: 1,
      onColumns: () => undefined,
      onRows: (rows) => {
        answer ??= rows[0]?.[0];
        return Promise.resolve();
      },
    });
  } catch (caught) {
    const action = mode === 'query' ? 'Cancelling the query' : 'Ending the session';
    failure = timedOut
      ? suiteError('TIMEOUT', `${action} took longer than ${KILL_TIMEOUT_MS / 1000} s.`)
      : asSuiteError(caught);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
    await aux?.close().catch(() => undefined);
  }
  const error = failure === null ? null : toSuiteError(failure);
  deps.events.broadcast('console.entry', {
    id: randomUUID(),
    connectionId: runtime.connectionId,
    sessionKey: CONSOLE_KEY,
    origin: 'admin',
    sql,
    startedAt: startedAt.toISOString(),
    durationMs: Date.now() - startedAt.getTime(),
    status: error === null ? 'ok' : error.code === 'CANCELLED' ? 'cancelled' : 'error',
    rowCount: null,
    rowsAffected: null,
    // Mapped messages only: a driver's own text never reaches the log (asSuiteError drops it).
    error: error?.message ?? null,
  });
  if (failure) throw failure;
  if (answer === false) throw processGone();
}
