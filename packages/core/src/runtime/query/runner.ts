import { randomUUID } from 'node:crypto';
import { setImmediate as yieldToLoop } from 'node:timers/promises';

import {
  suiteError,
  toSuiteError,
  type CORE_METHODS,
  type ConfirmationRequired,
  type ConnectionConfig,
  type ColumnMeta,
  type SuiteError,
  type ObjectRef,
  type ParsedParamsOf,
  type QueryParams,
  type QueryProgress,
  type ResultInfo,
  type RunOrigin,
  type StatementSummary,
} from '@suite/contracts';
import type { ExecuteResult } from '@suite/driver-api';
import { historyParameters, tokenize } from '@suite/sql-tools';

import type { EventBus, Logger, OriginPort, ResultStore, ResultWriter, SafetyGate } from '#core/services';
import type { AppStore } from '#core/store/types';
import { rowEditsOff } from '../capabilities';
import type { RuntimeConnectionManager } from '../connection-manager';
import type { ConnectionRuntime } from '../connection-runtime';
import { decideEditability, fromRelation, joinsSources, resultSource } from '../editability';
import type { RuntimeSession } from '../managed-session';
import { summarize } from '../safety';
import type { SchemaService } from '../schema/service';
import { keyColumns } from '../table/key';
import { stopCall } from './cancel';
import { toEditorPosition } from './positions';
import { createThrottle } from '#core/jobs/throttle';
import { createProgress, type Progress } from './progress';
import { planParameters, redactParamValues, type BoundStatement, type ParameterPlan } from './params';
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
  /** Table keys, for a result's editability (WP 3.1). */
  schema: Pick<SchemaService, 'table'>;
  /** How long a result waits for its table's key before it opens as not editable. */
  keyLookupTimeoutMs?: number;
  now?: () => Date;
  /** How long past the statement timeout the core waits for the driver before it ends the statement itself. */
  timeoutGraceMs?: number;
}

/** Rows per driver batch. */
const BATCH_SIZE = 1000;
/** query.statementProgress, at most 4 a second per statement (02 §5.aw). */
const STATEMENT_PROGRESS_MS = 250;

interface Run {
  runId: string;
  origin: OriginPort;
  /** The gate's, the console's and history's origin: typed text, or text the user accepted from AI (WP 5.17). */
  safetyOrigin: RunOrigin;
  connectionId: string;
  sessionKey: RunParams['sessionKey'];
  /** Chosen once, after the gate allowed the run: every statement runs there. */
  database: string | null;
  /** Aborted once the run is cancelled: the running statement's signal and the loop both follow it. */
  controller: AbortController;
  cancelRequested: boolean;
  /** The session running (or queued to run) a statement right now. */
  current: RuntimeSession | null;
  /** Whether that statement's call is on the session's driver; null until it reaches the front of the queue. */
  onDriver: (() => boolean) | null;
  /** Table keys looked up during this run, by table: one lookup per table per run. */
  keys: Map<string, Promise<string[] | null>>;
}

const isCancelled = (run: Run): boolean => run.cancelRequested || run.controller.signal.aborted;

type StatementStatus = 'ok' | 'error' | 'cancelled';

/** The statement's first keyword, for a statement the core stopped early. */
function commandOf(sql: string): string | null {
  const first = tokenize(sql, 'generic').find((t) => t.type !== 'whitespace' && t.type !== 'comment');
  return first && /^[A-Za-z]+$/.test(first.text) ? first.text.toUpperCase() : null;
}

/** What a statement's history entry keeps of the run's parameters: only those it uses (review of #212). */
function historyParamsOf(plan: ParameterPlan | null, statement: StatementSummary): { params?: QueryParams } {
  const used = plan?.usedIn(statement) ?? {};
  return Object.keys(used).length > 0 ? { params: historyParameters(used) } : {};
}

/**
 * A driver's error as the user sees it, for a run with parameters: the values of secret-looking keys redacted from its
 * message, detail and hint, and its position moved from the rewritten statement back to the one the user wrote.
 */
function asWritten(
  failure: SuiteError,
  plan: ParameterPlan | null,
  bound: BoundStatement | null,
): SuiteError {
  if (!plan) return failure;
  const redacted: SuiteError = {
    ...failure,
    message: redactParamValues(failure.message, plan.used),
    ...(failure.detail === undefined ? {} : { detail: redactParamValues(failure.detail, plan.used) }),
    ...(failure.hint === undefined ? {} : { hint: redactParamValues(failure.hint, plan.used) }),
  };
  if (!bound || !failure.position) return redacted;
  return {
    ...redacted,
    position: { ...failure.position, offset: bound.originalOffset(failure.position.offset) },
  };
}

export function createQueryRunner(deps: QueryRunnerDeps): QueryRunner {
  const { connections, results, safety, store, events, logger } = deps;
  const now = deps.now ?? (() => new Date());
  const timeoutGraceMs = deps.timeoutGraceMs ?? 1000;
  const keyLookupTimeoutMs = deps.keyLookupTimeoutMs ?? 2000;
  const runs = new Map<string, Run>();
  /** Orders statements handed to sessions: a session runs them first come, first served. */

  /**
   * A result's editability (WP 3.1): the safe-mode level as it is now, the one table its columns come from, and
   * that table's key, looked up once per run and bounded by `keyLookupTimeoutMs` (then: not editable).
   */
  async function editability(
    run: Run,
    columns: ColumnMeta[],
    sql: string,
    session: RuntimeSession,
  ): Promise<Pick<ResultInfo, 'editable' | 'notEditableReason'>> {
    // An engine that edits rows later (WP 5.5): never editable, whatever the result.
    if (rowEditsOff(connections.ready(run.connectionId).capabilities))
      return { editable: null, notEditableReason: 'asyncMutations' };
    const { level } = safety.effectiveLevel(run.connectionId);
    const dialect = connections.ready(run.connectionId).dialect().sqlToolsDialect;
    const options = { joined: joinsSources(sql, dialect), from: fromRelation(sql, dialect) };
    const source = level === 'readOnly' ? null : resultSource(columns, options);
    if (!source || 'reason' in source) return decideEditability(columns, null, level, options);
    const table: ObjectRef = {
      connectionId: run.connectionId,
      database: source.table.database ?? session.database,
      schema: source.table.schema,
      name: source.table.table,
      kind: 'table',
    };
    const id = JSON.stringify([table.database, table.schema, table.name]);
    let lookup = run.keys.get(id);
    if (!lookup) {
      lookup = deps.schema.table(table).then((structure) => keyColumns(structure, 'table'));
      run.keys.set(id, lookup);
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), keyLookupTimeoutMs);
    });
    try {
      const key = await Promise.race([lookup, timedOut]);
      if (key === 'timeout') {
        logger.warn('Looking up a table key for an editable result timed out');
        return { editable: null, notEditableReason: 'unknownSource' };
      }
      return decideEditability(columns, { table, keyColumns: key }, level, options);
    } catch (caught) {
      logger.warn('Looking up a table key for an editable result failed', {
        code: toSuiteError(caught).code,
      });
      return { editable: null, notEditableReason: 'unknownSource' };
    } finally {
      clearTimeout(timer);
    }
  }

  /** Runs one statement and reports it; returns how it ended. */
  async function runStatement(
    run: Run,
    params: RunParams,
    config: ConnectionConfig,
    statement: StatementSummary,
    plan: ParameterPlan | null,
  ): Promise<{ status: StatementStatus; error: SuiteError | null }> {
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
    /** Settles once query.resultOpened went out: progress and statementFinished wait for it. */
    let opening: Promise<void> | null = null;
    /** When the driver delivered the first rows, for the PERF-3 timings. */
    let firstRowsAt: number | null = null;
    /** The server's progress (WP 5.5): the first at once, at most 4 a second, the last before statementFinished. */
    const serverProgress = createThrottle<QueryProgress>(STATEMENT_PROGRESS_MS, (value) =>
      events.toOrigin(origin, 'query.statementProgress', { ...base, progress: value }),
    );
    let rowCount = 0;
    let truncated = false;
    let result: ExecuteResult | null = null;
    /** The statement as the driver got it, when the run has parameters. */
    let bound: BoundStatement | null = null;
    let error: SuiteError | null = null;
    let status: StatementStatus = 'ok';
    const notices: string[] = [];

    try {
      runtime = connections.ready(params.connectionId);
      const { engine, updatedAt } = runtime.config;
      const source = { connectionId: params.connectionId, engine, savedAt: updatedAt };
      session = await connections.session(params.connectionId, params.sessionKey, {
        database: run.database,
      });
      bound = plan ? plan.bind(statement, session.dialect()) : null;
      const text = bound?.sql ?? statement.sql;
      const connectionDialect = runtime.dialect();
      const explain = (sql: string): string =>
        params.options?.explain ? connectionDialect.explain(sql) : sql;
      const sql = explain(text);
      // The console log shows what the driver got, unless values were written into it: then the user's placeholders.
      const consoleEntry = plan && {
        sql: explain(bound?.inlined ? statement.sql : text),
        redact: (message: string) => redactParamValues(message, plan.used),
      };
      attempted = true;
      run.current = session;
      run.onDriver = null;
      result = await session.execute(sql, {
        origin: run.safetyOrigin,
        ...(bound?.values ? { params: bound.values } : {}),
        ...(consoleEntry ? { consoleEntry } : {}),
        onStart: (onDriver) => (run.onDriver = onDriver),
        signal: controller.signal,
        batchSize: BATCH_SIZE,
        onColumns(columns) {
          const opened = results.create({
            columns,
            runId,
            statementIndex: statement.index,
            origin,
            source,
          });
          writer = opened;
          let announced = false;
          /** The latest count while resultOpened waits; sent once it went out. */
          let held: number | null = null;
          const sendProgress = (count: number): void =>
            events.toOrigin(origin, 'query.resultProgress', { resultId: opened.id, rowCount: count });
          progress = createProgress({
            send: (count) => {
              if (announced) sendProgress(count);
              else held = count;
            },
          });
          // The key lookup is async and the driver calls this synchronously: rows keep arriving in the store while
          // it runs, and resultOpened carries the editability once it is known (WP 3.1; no new event).
          const current = session as RuntimeSession;
          opening = editability(run, columns, sql, current)
            .catch((caught: unknown): Pick<ResultInfo, 'editable' | 'notEditableReason'> => {
              logger.warn('Deciding whether a result is editable failed', {
                code: toSuiteError(caught).code,
              });
              return { editable: null, notEditableReason: 'unknownSource' };
            })
            .then(({ editable, notEditableReason }) => {
              try {
                results.setEditable(opened.id, editable, notEditableReason);
                events.toOrigin(origin, 'query.resultOpened', { ...base, result: results.info(opened.id) });
              } catch (caught) {
                // The result went away meanwhile (its window closed): nothing to open.
                logger.warn('Opening a result failed', { code: toSuiteError(caught).code });
                return;
              }
              markResultOpened(runId, statement.index);
              // PERF-3 timings (test builds only): when the driver's first rows really came.
              if (firstRowsAt !== null) markFirstRows(runId, statement.index, firstRowsAt);
              announced = true;
              if (held !== null) sendProgress(held);
            });
        },
        async onRows(rows) {
          firstRowsAt ??= performance.timeOrigin + performance.now();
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
          // Let waiting requests (the window's first results.rows) run between batches (PERF-3).
          await yieldToLoop();
          // Enough rows: stop fetching the rest. A statement that changes data must finish, so it is drained instead.
          if (truncated && statement.classification.kind === 'read') stop();
        },
        onNotice: (message) => notices.push(message),
        onProgress: (value) => serverProgress.push({ ...value }),
      });
    } catch (caught) {
      const failure = toSuiteError(caught);
      if (timedOut)
        error = toSuiteError(
          suiteError('TIMEOUT', `The statement ran longer than ${timeoutSeconds} s`, {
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
        error = toEditorPosition(asWritten(failure, plan, bound), {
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
      run.onDriver = null;
    }

    await (opening as Promise<void> | null);
    const opened = writer as ResultWriter | null;
    if (opened) {
      if (error) opened.fail(error);
      else opened.complete({ truncated: truncated || status === 'cancelled' });
    }
    await (progress as Progress | null)?.flush();
    serverProgress.flush();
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
      ...(bound?.inlined ? { paramsInlined: true } : {}),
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
        origin: run.safetyOrigin,
        ...historyParamsOf(plan, statement),
      });
    } catch (caught) {
      logger.warn('Recording query history failed', { code: toSuiteError(caught).code });
    }
    return { status, error };
  }

  async function execute(
    run: Run,
    params: RunParams,
    config: ConnectionConfig,
    statements: StatementSummary[],
    plan: ParameterPlan | null,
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
      const { status } = await runStatement(run, params, config, statement, plan);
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
      if (signal?.aborted) throw suiteError('CANCELLED', 'Cancelled');
      const config = store.connections.get(params.connectionId);
      if (!config) throw suiteError('NOT_FOUND', `Connection ${params.connectionId} not found`);
      const runtime = connections.ready(params.connectionId);
      const sqlDialect = runtime.dialect().sqlToolsDialect;
      const statements = summarize(params.sql, sqlDialect);
      // Values are checked before the gate: a missing or unbindable one refuses the run before anything is confirmed.
      const plan =
        params.params && Object.keys(params.params).length > 0
          ? planParameters({
              sql: params.sql,
              sqlDialect,
              styles: store.settings.get()['query.parameterStyles'],
              params: params.params,
            })
          : null;
      const gate = await safety.check({
        connectionId: params.connectionId,
        sessionKey: params.sessionKey,
        statements,
        origin: params.origin ?? 'editor',
        ...(plan && plan.digest !== '' ? { paramsDigest: plan.digest } : {}),
        ...(params.confirmationToken === undefined ? {} : { confirmationToken: params.confirmationToken }),
      });
      if ('status' in gate) return gate;

      // Only a run the gate allowed changes the tab's database.
      if (params.database !== undefined)
        runtime.select(params.sessionKey, params.database ?? runtime.defaultDatabase());
      const run: Run = {
        runId: `run_${randomUUID()}`,
        origin,
        safetyOrigin: params.origin ?? 'editor',
        connectionId: params.connectionId,
        sessionKey: params.sessionKey,
        database: runtime.selectedDatabase(params.sessionKey),
        onDriver: null,
        controller: new AbortController(),
        cancelRequested: false,
        current: null,
        keys: new Map(),
      };
      runs.set(run.runId, run);
      // After the response: no event for this run may arrive before the window knows its runId.
      setTimeout(() => {
        execute(run, params, config, statements, plan)
          .catch((caught: unknown) => {
            logger.error('A query run failed unexpectedly', { code: toSuiteError(caught).code });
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
      if (run.origin.id !== origin.id) throw suiteError('NOT_FOUND', `Run ${runId} not found`);
      if (run.cancelRequested) return;
      run.cancelRequested = true;
      const session = run.current;
      // A statement still queued behind another call on its session (another run's, or an explain's exclusive slot)
      // never reached the driver: its aborted signal is enough (stopCall).
      if (!session) {
        run.controller.abort();
        return;
      }
      await stopCall({ connections, logger }, session, run.onDriver, () => run.controller.abort());
    },

    releaseOrigin(origin) {
      for (const run of runs.values()) {
        if (run.origin.id !== origin.id || run.cancelRequested) continue;
        run.cancelRequested = true;
        run.controller.abort();
      }
    },
  };
}
