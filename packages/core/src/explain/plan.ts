import {
  ExplainPlanSchema,
  suiteError,
  toSuiteError,
  type ConfirmationRequired,
  type CORE_METHODS,
  type ExplainPlan,
  type ParsedParamsOf,
  type SafetyOrigin,
} from '@suite/contracts';
import type { IntrospectionStatement } from '@suite/driver-api';

import type { ConnectionRuntime } from '#core/runtime/connection-runtime';
import { runtimeInternals, type RuntimeInternals } from '#core/runtime/internals';
import { asSuiteError, type RuntimeSession } from '#core/runtime/managed-session';
import { stopCall } from '#core/runtime/query/cancel';
import { summarize } from '#core/runtime/safety';
import type { CoreServices } from '#core/services';

import { capPlan } from './cap';
import { highlights } from './highlights';
import { fillRelations, fullScanRelations, relationKey } from './relations';

// explain.plan (WP 5.9 plan §2.1–§2.3, Task E2). A plan-only explain runs nothing, so the gate judges the plan-only
// EXPLAIN, a read: it asks only at confirmAll. ANALYZE runs the statement, so the gate judges the statement as it
// does for the editor, and a protected connection always asks. The two digests differ, so a plan-only token can
// never confirm ANALYZE. ANALYZE then runs inside a transaction (or a savepoint in the tab's own) that is always
// rolled back, all in one queue slot of the tab's session, so no other statement comes between the steps.

export type ExplainPlanParams = ParsedParamsOf<typeof CORE_METHODS, 'explain.plan'>;

export type ExplainDeps = Pick<CoreServices, 'safety' | 'store' | 'logger'> &
  Pick<RuntimeInternals, 'connections' | 'protection'> & {
    /** How long after `query.statementTimeoutSeconds` the core stops waiting for the server's own timeout. */
    timeoutGraceMs?: number;
  };

/** The deps the explain handlers, and WP 5.10's activity handlers, take from the core's services. */
export function explainDeps(services: CoreServices): ExplainDeps {
  const { connections, protection } = runtimeInternals(services);
  return { safety: services.safety, store: services.store, logger: services.logger, connections, protection };
}

const SAVEPOINT = 'suite_explain';

/** More than one statement, or text cut short (WP 5.10: another session's): INVALID_INPUT `oneStatement`. */
export const oneStatement = () =>
  suiteError('INVALID_INPUT', 'EXPLAIN takes one statement.', { data: { reason: 'oneStatement' } });
const cancelled = () => suiteError('CANCELLED', 'Cancelled');

/** The driver's explainPlan, refusing an engine without the feature the call needs. */
function explainerOf(runtime: ConnectionRuntime, analyze: boolean) {
  const features = runtime.capabilities?.features ?? [];
  const explain = runtime.descriptor.explainPlan?.bind(runtime.descriptor);
  if (!explain || !features.includes('explainPlan'))
    throw suiteError('UNSUPPORTED', `${runtime.descriptor.info.displayName} can't show a plan`);
  if (analyze && !features.includes('explainAnalyze'))
    throw suiteError(
      'UNSUPPORTED',
      `${runtime.descriptor.info.displayName} plans statements without running them.`,
    );
  return explain;
}

/** explain.plan: gates the call as §2.1 says, then plans the one statement on the tab's session. */
export async function planStatement(
  deps: ExplainDeps,
  params: ExplainPlanParams,
  signal: AbortSignal,
): Promise<{ status: 'done'; plan: ExplainPlan } | ConfirmationRequired> {
  if (signal.aborted) throw cancelled();
  const { connectionId, sessionKey } = params;
  const runtime = deps.connections.ready(connectionId);
  const { sqlToolsDialect } = runtime.dialect();
  const statements = summarize(params.sql, sqlToolsDialect);
  const statement = statements[0];
  if (statements.length !== 1 || !statement) throw oneStatement();
  const analyze = params.analyze === true;
  explainerOf(runtime, analyze);

  const gate = await deps.safety.check({
    connectionId,
    sessionKey,
    statements: analyze ? statements : summarize(runtime.dialect().explain(statement.sql), sqlToolsDialect),
    // WP 5.17: ANALYZE of AI text is a run of AI text.
    origin: params.origin ?? 'editor',
    // Its token is for this rolled-back ANALYZE only: query.run can't redeem it (review of #182).
    ...(analyze ? { purpose: 'explainAnalyze' as const } : {}),
    ...(analyze && deps.protection.connectionPolicy(connectionId).protected
      ? { atLeast: 'confirm' as const }
      : {}),
    ...(params.confirmationToken === undefined ? {} : { confirmationToken: params.confirmationToken }),
  });
  if ('status' in gate) return gate;

  // As query.run does: a database in the call is the tab's from now on.
  if (params.database !== undefined) runtime.select(sessionKey, params.database ?? runtime.defaultDatabase());
  const session = await deps.connections.session(connectionId, sessionKey, {
    database: runtime.selectedDatabase(sessionKey),
  });
  const plan = await planOn(deps, session, statement.sql, {
    analyze,
    signal,
    origin: params.origin ?? 'editor',
  });
  return { status: 'done', plan };
}

/** The statements around ANALYZE that undo it: a transaction of its own, or a savepoint inside the tab's. */
function rollbackWrap(transaction: ReturnType<RuntimeSession['driver']['transactionState']>) {
  if (transaction === 'idle') return { begin: 'BEGIN', end: ['ROLLBACK'] };
  if (transaction === 'active')
    return {
      begin: `SAVEPOINT ${SAVEPOINT}`,
      end: [`ROLLBACK TO SAVEPOINT ${SAVEPOINT}`, `RELEASE SAVEPOINT ${SAVEPOINT}`],
    };
  // A failed transaction runs nothing until it's rolled back, and one we can't see into can't be wrapped safely.
  throw suiteError('QUERY_ERROR', "Roll back the tab's transaction first");
}

/**
 * The part after the gate, which 5.10 and 5.18 reuse: the driver's plan of `sql` on `session`, ANALYZE inside a
 * rollback, then cut to the contract's limits, with its relations filled in and its highlights. Cancel (`signal`)
 * and `query.statementTimeoutSeconds` stop the statement on the server, and the rollback still runs.
 */
export async function planOn(
  deps: ExplainDeps,
  session: RuntimeSession,
  sql: string,
  opts: { analyze: boolean; signal: AbortSignal; origin: SafetyOrigin },
): Promise<ExplainPlan> {
  const runtime = deps.connections.ready(session.connectionId);
  const explain = explainerOf(runtime, opts.analyze);
  const timeoutSeconds = deps.store.settings.get()['query.statementTimeoutSeconds'];
  const controller = new AbortController();
  let onDriver: (() => boolean) | null = null;
  let timedOut = false;
  /** True while the call's own statements run. Once it's over, a cancel stays off the server (review of #182). */
  let explaining = true;
  let stopping: Promise<void> | null = null;
  const stop = (): void => {
    const onCall = onDriver;
    stopping ??= stopCall(deps, session, onCall && (() => explaining && onCall()), () => controller.abort());
  };
  const stopped = (): Promise<void> => stopping ?? Promise.resolve();
  if (opts.signal.aborted) throw cancelled();
  opts.signal.addEventListener('abort', stop, { once: true });
  const timer =
    timeoutSeconds > 0
      ? setTimeout(
          () => {
            timedOut = true;
            stop();
          },
          timeoutSeconds * 1000 + (deps.timeoutGraceMs ?? 1000),
        )
      : null;

  const startedAt = new Date();
  /** The last statement the driver reported: the EXPLAIN it sent, which history keeps for ANALYZE. */
  let reported: string | null = null;
  let undone = true;
  let ran: ExplainPlan;
  try {
    const plan = await session.exclusive(
      opts.origin,
      async (driver, tools) => {
        const before = driver.transactionState();
        const wrap = opts.analyze ? rollbackWrap(before) : null;
        let begun = false;
        try {
          if (wrap) {
            await tools.exec(wrap.begin, controller.signal);
            begun = true;
            undone = false;
          }
          return await explain(driver, sql, {
            analyze: opts.analyze,
            signal: controller.signal,
            onStatement: (statement: IntrospectionStatement) => {
              reported = statement.sql;
              tools.opts.onStatement?.(statement);
            },
          });
        } finally {
          // A server cancel now would stop the rollback, and with it the tab's own transaction.
          explaining = false;
          // A cancel that lands while BEGIN runs can leave the transaction BEGIN opened, so the end runs whenever the
          // begin did or the transaction state moved. A cancelled call still rolls back: its own signal can't stop it.
          if (wrap && (begun || driver.transactionState() !== before)) {
            undone = false;
            try {
              for (const statement of wrap.end) await tools.exec(statement, new AbortController().signal);
              undone = true;
            } catch (caught) {
              deps.logger.warn('Rolling back EXPLAIN ANALYZE failed', { code: toSuiteError(caught).code });
            }
          }
        }
      },
      { onStart: (onSlotDriver) => (onDriver = onSlotDriver) },
    );
    if (opts.analyze)
      record(deps, session, {
        sql: reported ?? sql,
        startedAt,
        status: 'ok',
        error: null,
        origin: opts.origin,
      });
    ran = plan;
  } catch (caught) {
    const failure = timedOut
      ? suiteError('TIMEOUT', `The statement ran longer than ${timeoutSeconds} s`, {
          hint: 'Raise the statement timeout in the settings, or set it to 0 for none.',
        })
      : asSuiteError(caught);
    if (opts.analyze)
      record(deps, session, {
        sql: reported ?? sql,
        origin: opts.origin,
        startedAt,
        status: toSuiteError(failure).code === 'CANCELLED' ? 'cancelled' : 'error',
        error: failure.message,
      });
    throw failure;
  } finally {
    if (timer) clearTimeout(timer);
    opts.signal.removeEventListener('abort', stop);
    await stopped();
    // ANALYZE's changes may still be open on the session: closing it is how the server rolls them back.
    if (!undone)
      await deps.connections.closeSession(session.connectionId, session.key).catch(() => undefined);
  }
  return finish(deps, session, ran);
}

/** ANALYZE ran the statement, so history keeps it, as the EXPLAIN the driver sent. */
function record(
  deps: ExplainDeps,
  session: RuntimeSession,
  run: {
    sql: string;
    startedAt: Date;
    status: 'ok' | 'error' | 'cancelled';
    error: string | null;
    origin: SafetyOrigin;
  },
): void {
  try {
    deps.store.history.add({
      connectionId: session.connectionId,
      connectionName: deps.store.connections.get(session.connectionId)?.name ?? '',
      database: session.database,
      sql: run.sql,
      executedAt: run.startedAt.toISOString(),
      durationMs: Date.now() - run.startedAt.getTime(),
      status: run.status,
      rowCount: null,
      rowsAffected: null,
      errorMessage: run.error,
      origin: run.origin,
    });
  } catch (caught) {
    deps.logger.warn('Recording query history failed', { code: toSuiteError(caught).code });
  }
}

/** The driver's plan cut, checked, with its relations filled in and its highlights. Never quotes plan text. */
async function finish(
  deps: ExplainDeps,
  session: RuntimeSession,
  driverPlan: ExplainPlan,
): Promise<ExplainPlan> {
  let plan: ExplainPlan;
  try {
    plan = ExplainPlanSchema.parse(capPlan(driverPlan));
  } catch {
    throw suiteError('INTERNAL', "The driver returned a plan the app can't read");
  }
  plan = fillRelations(plan, session.connectionId, session.database);
  return {
    ...plan,
    highlights: highlights(plan, {
      estimateMissFactor: deps.store.settings.get()['explain.estimateMissFactor'],
      relationRows: await relationSizes(deps, plan),
    }),
  };
}

/** The full-scanned relations' estimated sizes, from the `meta` session. A size is only a hint: failures are skipped. */
async function relationSizes(deps: ExplainDeps, plan: ExplainPlan): Promise<Map<string, number>> {
  const sizes = new Map<string, number>();
  for (const ref of fullScanRelations(plan)) {
    try {
      const database = ref.database ?? deps.connections.ready(ref.connectionId).defaultDatabase();
      const meta = await deps.connections.session(ref.connectionId, 'meta', { database });
      const rows = await meta.introspect(`Row estimate of ${ref.name}`, (i) =>
        i.estimateCount({ ...ref, connectionId: '' }),
      );
      if (rows !== null) sizes.set(relationKey(ref), rows);
    } catch {
      // Without its size, the node's own rows decide.
    }
  }
  return sizes;
}
