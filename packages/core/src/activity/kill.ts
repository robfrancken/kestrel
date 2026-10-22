import { randomUUID } from 'node:crypto';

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
// `admin` as it decides `structure`, and its confirmation names the target. It runs on a short-lived connection of
// its own, bounded by KILL_TIMEOUT_MS, and is recorded once in the console log.

/** How long the kill's own connection and statement may take together. */
export const KILL_TIMEOUT_MS = 10_000;

/** The session key the kill's confirmation is bound to: no window session's, so query.run can't redeem its token. */
const GATE_KEY = 'meta';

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

  const statement = killSummary(summarize(dialect.kill({ processId, mode }), dialect.sqlToolsDialect), mode);
  const gate = await deps.safety.check({
    connectionId,
    sessionKey: GATE_KEY,
    statements: [statement],
    origin: 'admin',
    ...(params.confirmationToken === undefined ? {} : { confirmationToken: params.confirmationToken }),
  });
  if ('status' in gate) return { ...gate, process: killTargetOf(process) };

  await runKill(deps, runtime, statement.sql, signal);
  return { status: 'done' };
}

/**
 * Runs the kill on a connection of its own (as cancelOnServer does), closed afterwards, and records it. One row whose
 * first cell is `false` (Postgres, for a pid that is no longer a backend) means nothing was killed.
 */
async function runKill(
  deps: ActivityDeps,
  runtime: ConnectionRuntime,
  sql: string,
  signal: AbortSignal,
): Promise<void> {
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
    aux = await runtime.descriptor.connect(
      await connector.params(runtime.defaultDatabase()),
      controller.signal,
    );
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
    failure = timedOut
      ? suiteError('TIMEOUT', `Ending the session took longer than ${KILL_TIMEOUT_MS / 1000} s.`)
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
    sessionKey: GATE_KEY,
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
