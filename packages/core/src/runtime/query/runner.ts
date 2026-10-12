import { randomUUID } from 'node:crypto';

import {
  ftError,
  toFtError,
  type CORE_METHODS,
  type ConfirmationRequired,
  type ConnectionConfig,
  type FtError,
  type ParsedParamsOf,
  type StatementSummary,
} from '@suite/contracts';
import type { ExecuteResult } from '@suite/driver-api';
import { tokenize } from '@suite/sql-tools';

import type { EventBus, Logger, OriginPort, ResultStore, ResultWriter, SafetyGate } from '../../services';
import type { AppStore } from '../../store/types';
import type { RuntimeConnectionManager } from '../connection-manager';
import type { ConnectionRuntime } from '../connection-runtime';
import type { RuntimeSession } from '../managed-session';
import { summarize } from '../safety';
import { toEditorPosition } from './positions';
import { createProgress, type Progress } from './progress';
import { markFirstRows, markResultOpened } from './test-timings';

// query.run (spec 01 §4.2, 02 §5.10): split with the driver's dialect, pass the safety gate, then run the statements
// one by one on the tab's session in the background, reporting statementStarted → resultOpened → resultProgress →
// statementFinished for each and runFinished at the end, to the window that asked only.

export type RunParams = ParsedParamsOf<typeof CORE_METHODS, 'query.run'>;

export type RunStarted = { status: 'started'; runId: string; statements: StatementSummary[] };

export interface QueryRunner {
  /** Starts a run, or returns the confirmation the gate asks for. Throws only before anything runs. */
  run(
    params: RunParams,
    origin: OriginPort,
    signal?: AbortSignal,
  ): Promise<RunStarted | ConfirmationRequired>;
  /**
   * Ends the running statement as `cancelled` (through the driver's cancel) and skips the rest. A no-op for an
   * unknown or finished run; NOT_FOUND for another window's run.
   */
  cancel(runId: string, origin: OriginPort): Promise<void>;
  /** Cancels every run of a window that went away. */
  releaseOrigin(origin: OriginPort): void;
}

export interface QueryRunnerDeps {
  connections: RuntimeConnectionManager;
  results: ResultStore;
  safety: SafetyGate;
  store: AppStore;
  events: EventBus;
  logger: Logger;
  now?: () => Date;
  /** How long past the statement timeout the core waits for the driver before it ends the statement itself. */
  timeoutGraceMs?: number;
}

/** Rows per driver batch. */
const BATCH_SIZE = 1000;
/** How long a cancel waits for the driver's own cancel before the core stops waiting for the statement. */
const CANCEL_FALLBACK_MS = 500;
/** How long a cancel waits for the server at all; past it the session is closed instead. */
const CANCEL_GIVE_UP_MS = 2000;

interface Run {
  runId: string;
  origin: OriginPort;
  connectionId: string;
  sessionKey: RunParams['sessionKey'];
  /** Chosen once, after the gate allowed the run: every statement runs there. */
  database: string | null;
  /** Aborted once the run is cancelled: the running statement's signal and the loop both follow it. */
  controller: AbortController;
  cancelRequested: boolean;
  /** The session running (or queued to run) a statement right now, and that statement's place in line. */
  current: RuntimeSession | null;
  seq: number;
}

const isCancelled = (run: Run): boolean => run.cancelRequested || run.controller.signal.aborted;

type StatementStatus = 'ok' | 'error' | 'cancelled';

/** The statement's first keyword, for a statement the core stopped early. */
function commandOf(sql: string): string | null {
  const first = tokenize(sql, 'generic').find((t) => t.type !== 'whitespace' && t.type !== 'comment');
  return first && /^[A-Za-z]+$/.test(first.text) ? first.text.toUpperCase() : null;
}

export function createQueryRunner(deps: QueryRunnerDeps): QueryRunner {
  const { connections, results, safety, store, events, logger } = deps;
  const now = deps.now ?? (() => new Date());
  const timeoutGraceMs = deps.timeoutGraceMs ?? 1000;
  const runs = new Map<string, Run>();
  /** Orders statements handed to sessions: a session runs them first come, first served. */
  let nextSeq = 0;

  /** Runs one statement and reports it; returns how it ended. */
  async function runStatement(
    run: Run,
    params: RunParams,
    config: ConnectionConfig,
    statement: StatementSummary,
  ): Promise<{ status: StatementStatus; error: FtError | null }> {
    const { origin, runId } = run;
    const base = { runId, index: statement.index };
    const settings = store.settings.get();
    const maxRows = params.options?.maxRows ?? settings['query.maxResultRows'];
    const timeoutSeconds = settings['query.statementTimeoutSeconds'];
    const startedAt = now().toISOString();
    const t0 = performance.now();
    events.toOrigin(origin, 'query.statementStarted', { ...base, startedAt });

    const controller = new AbortController();
    const stop = (): void => controller.abort();
    run.controller.signal.addEventListener('abort', stop);
    let timedOut = false;
    const timer =
      timeoutSeconds > 0
        ? setTimeout(
            () => {
              timedOut = true;
              stop();
            },
            timeoutSeconds * 1000 + timeoutGraceMs,
          )
        : null;

    let runtime: ConnectionRuntime | null = null;
    let session: RuntimeSession | null = null;
    let attempted = false;
    let writer: ResultWriter | null = null;
    let progress: Progress | null = null;
    let rowCount = 0;
    let truncated = false;
    let result: ExecuteResult | null = null;
    let error: FtError | null = null;
    let status: StatementStatus = 'ok';
    const notices: string[] = [];

    try {
      runtime = connections.ready(params.connectionId);
      session = await connections.session(params.connectionId, params.sessionKey, {
        database: run.database,
      });
      const sql = params.options?.explain ? runtime.dialect().explain(statement.sql) : statement.sql;
      attempted = true;
      run.current = session;
      run.seq = ++nextSeq;
      result = await session.execute(sql, {
        origin: 'editor',
        signal: controller.signal,
        batchSize: BATCH_SIZE,
        onColumns(columns) {
          const opened = results.create({ columns, runId, statementIndex: statement.index, origin });
          writer = opened;
          progress = createProgress({
            send: (count) =>
              events.toOrigin(origin, 'query.resultProgress', { resultId: opened.id, rowCount: count }),
          });
          events.toOrigin(origin, 'query.resultOpened', { ...base, result: results.info(opened.id) });
          markResultOpened(runId, statement.index);
        },
        async onRows(rows) {
          markFirstRows(runId, statement.index);
          if (!writer || truncated) return;
          let take = rows;
          if (maxRows > 0 && rowCount + rows.length > maxRows) {
            take = rows.slice(0, maxRows - rowCount);
            truncated = true;
          }
          await writer.append(take);
          rowCount += take.length;
          progress?.update(rowCount);
          // Enough rows: stop fetching the rest. A statement that changes data must finish, so it is drained instead.
          if (truncated && statement.classification.kind === 'read') stop();
        },
        onNotice: (message) => notices.push(message),
      });
    } catch (caught) {
      const failure = toFtError(caught);
      if (timedOut)
        error = toFtError(
          ftError('TIMEOUT', `The statement ran longer than ${timeoutSeconds} s`, {
            hint: 'Raise the statement timeout in the settings, or set it to 0 for none.',
          }),
        );
      else if (truncated && !isCancelled(run))
        result = {
          returnedRows: true,
          rowsAffected: null,
          command: commandOf(statement.sql),
          lastInsertId: null,
        };
      else if (isCancelled(run) || failure.code === 'CANCELLED') status = 'cancelled';
      else
        error = toEditorPosition(failure, {
          sql: params.sql,
          sqlOffset: params.sqlOffset,
          statementStart: statement.start,
          statementEnd: statement.end,
        });
      if (error) status = 'error';
    } finally {
      if (timer) clearTimeout(timer);
      run.controller.signal.removeEventListener('abort', stop);
      run.current = null;
    }

    const opened = writer as ResultWriter | null;
    if (opened) {
      if (error) opened.fail(error);
      else opened.complete({ truncated: truncated || status === 'cancelled' });
    }
    await (progress as Progress | null)?.flush();
    const durationMs = Math.round(performance.now() - t0);

    if (attempted && statement.classification.kind === 'ddl') {
      // DDL may have changed the schema even when it failed part-way.
      connections.invalidate(params.connectionId);
      events.broadcast('schema.invalidated', {
        connectionId: params.connectionId,
        database: session?.database ?? null,
        schema: session?.state().schema ?? null,
        ref: null,
      });
    }
    // The runtime as it was when the statement started: the connection may have closed since.
    if (runtime && session) runtime.broadcastSession(session);

    events.toOrigin(origin, 'query.statementFinished', {
      ...base,
      status,
      durationMs,
      rowsAffected: result?.rowsAffected ?? null,
      notices,
      error,
      resultId: opened?.id ?? null,
      command: result?.command ?? null,
    });
    try {
      store.history.add({
        connectionId: params.connectionId,
        connectionName: config.name,
        database: session?.database ?? null,
        sql: statement.sql,
        executedAt: startedAt,
        durationMs,
        status,
        rowCount: opened ? rowCount : null,
        rowsAffected: result?.rowsAffected ?? null,
        errorMessage: error?.message ?? null,
        origin: 'editor',
      });
    } catch (caught) {
      logger.warn('Recording query history failed', { code: toFtError(caught).code });
    }
    return { status, error };
  }

  async function execute(
    run: Run,
    params: RunParams,
    config: ConnectionConfig,
    statements: StatementSummary[],
  ): Promise<void> {
    const t0 = performance.now();
    const stopOnError = params.options?.stopOnError ?? store.settings.get()['query.stopOnError'];
    let halted: 'error' | 'cancelled' | null = null;
    let anyError = false;
    for (const statement of statements) {
      if (halted === null && isCancelled(run)) halted = 'cancelled';
      if (halted !== null) {
        events.toOrigin(run.origin, 'query.statementFinished', {
          runId: run.runId,
          index: statement.index,
          status: 'skipped',
          durationMs: 0,
          rowsAffected: null,
          notices: [],
          error: null,
          resultId: null,
          command: null,
        });
        continue;
      }
      const { status } = await runStatement(run, params, config, statement);
      if (status === 'cancelled') halted = 'cancelled';
      if (status === 'error') {
        anyError = true;
        if (stopOnError) halted = 'error';
      }
    }
    events.toOrigin(run.origin, 'query.runFinished', {
      runId: run.runId,
      status: halted === 'cancelled' ? 'cancelled' : anyError ? 'error' : 'ok',
      durationMs: Math.round(performance.now() - t0),
    });
  }

  return {
    async run(params, origin, signal) {
      if (signal?.aborted) throw ftError('CANCELLED', 'Cancelled');
      const config = store.connections.get(params.connectionId);
      if (!config) throw ftError('NOT_FOUND', `Connection ${params.connectionId} not found`);
      const runtime = connections.ready(params.connectionId);
      const statements = summarize(params.sql, runtime.dialect().sqlToolsDialect);
      const gate = await safety.check({
        connectionId: params.connectionId,
        sessionKey: params.sessionKey,
        statements,
        origin: 'editor',
        ...(params.confirmationToken === undefined ? {} : { confirmationToken: params.confirmationToken }),
      });
      if ('status' in gate) return gate;

      // Only a run the gate allowed changes the tab's database.
      if (params.database !== undefined)
        runtime.select(params.sessionKey, params.database ?? runtime.defaultDatabase());
      const run: Run = {
        runId: `run_${randomUUID()}`,
        origin,
        connectionId: params.connectionId,
        sessionKey: params.sessionKey,
        database: runtime.selectedDatabase(params.sessionKey),
        seq: 0,
        controller: new AbortController(),
        cancelRequested: false,
        current: null,
      };
      runs.set(run.runId, run);
      // After the response: no event for this run may arrive before the window knows its runId.
      setTimeout(() => {
        execute(run, params, config, statements)
          .catch((caught: unknown) => {
            logger.error('A query run failed unexpectedly', { code: toFtError(caught).code });
            events.toOrigin(origin, 'query.runFinished', {
              runId: run.runId,
              status: 'error',
              durationMs: 0,
            });
          })
          .finally(() => runs.delete(run.runId));
      }, 0);
      return { status: 'started', runId: run.runId, statements };
    },

    async cancel(runId, origin) {
      const run = runs.get(runId);
      if (!run) return;
      if (run.origin.id !== origin.id) throw ftError('NOT_FOUND', `Run ${runId} not found`);
      if (run.cancelRequested) return;
      run.cancelRequested = true;
      const session = run.current;
      const seq = run.seq;
      // A statement still queued behind another one never reached the driver: its aborted signal is enough, and a
      // server cancel would stop the statement ahead of it.
      const queued = [...runs.values()].some((r) => r !== run && r.current === session && r.seq < seq);
      if (!session || queued) {
        run.controller.abort();
        return;
      }
      // The server stops the statement; if that takes too long or fails, the core stops waiting for it.
      const fallback = setTimeout(() => run.controller.abort(), CANCEL_FALLBACK_MS);
      let stopped = false;
      try {
        stopped = await cancelOnServer(run, session, seq);
      } catch (caught) {
        logger.warn('Cancelling a statement on the server failed', { code: toFtError(caught).code });
      } finally {
        clearTimeout(fallback);
        run.controller.abort();
      }
      // The statement may still hold the connection: a fresh session replaces it on the next use.
      if (!stopped) await connections.closeSession(run.connectionId, run.sessionKey).catch(() => undefined);
    },

    releaseOrigin(origin) {
      for (const run of runs.values()) {
        if (run.origin.id !== origin.id || run.cancelRequested) continue;
        run.cancelRequested = true;
        run.controller.abort();
      }
    },
  };

  /**
   * descriptor.cancel with a short-lived auxiliary connection to the same database, which the driver closes. True
   * when the server answered in time. The auxiliary connection is only used while the same statement still runs, so
   * a late cancel can't stop the next one.
   */
  async function cancelOnServer(run: Run, session: RuntimeSession, seq: number): Promise<boolean> {
    const runtime = connections.ready(run.connectionId);
    const giveUp = new AbortController();
    const stillRunning = (): boolean => !giveUp.signal.aborted && run.current === session && run.seq === seq;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<false>((resolve) => {
      timer = setTimeout(() => {
        giveUp.abort();
        resolve(false);
      }, CANCEL_GIVE_UP_MS);
    });
    const cancelled = runtime.descriptor
      .cancel(session.driver, async () => {
        const connector = runtime.connector;
        if (!connector) throw ftError('NOT_FOUND', `Connection ${run.connectionId} is not open`);
        const aux = await runtime.descriptor.connect(await connector.params(session.database), giveUp.signal);
        if (!stillRunning()) {
          await aux.close().catch(() => undefined);
          throw ftError('CANCELLED', 'The statement already ended');
        }
        return aux;
      })
      .then(() => true as const);
    try {
      return await Promise.race([cancelled, timedOut]);
    } finally {
      clearTimeout(timer);
      cancelled.catch(() => undefined);
    }
  }
}
