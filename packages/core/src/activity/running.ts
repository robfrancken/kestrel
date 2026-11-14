import { randomUUID } from 'node:crypto';

import { suiteError, type ExplainPlan } from '@suite/contracts';

import { oneStatement, planOn } from '#core/explain/plan';
import { summarize } from '#core/runtime/safety';
import { readOnlyStatements } from '#core/runtime/session-read-only';
import { readProcesses } from './list';
import { processGone, type ActivityDeps } from './methods';

// explain.running (WP 4.1, WP 5.10 plan §2.8): the plan of the statement another session runs. Its text comes from a
// fresh process list and must be one whole statement; the plan-only EXPLAIN is gated as the app's own read, so it never
// asks, and anything the classifier doesn't call a read is refused. It plans on a short-lived job session of that
// session's database (Postgres binds sessions to one; on MySQL, meta's database stays as it is), with 5.9's planOn.
// Never ANALYZE. Planning can run functions the text names (Postgres folds IMMUTABLE ones), and the text is someone
// else's: where the engine can make a session read-only, the job session is made read-only before it plans, and it is
// closed with a rollback afterwards (review of #198).

const nothingRunning = () =>
  suiteError('INVALID_INPUT', 'That session is running nothing to plan.', {
    data: { reason: 'nothingRunning' },
  });

export async function planRunning(
  deps: ActivityDeps,
  params: { connectionId: string; processId: string },
  signal: AbortSignal,
): Promise<{ plan: ExplainPlan }> {
  const { connectionId, processId } = params;
  const runtime = deps.connections.ready(connectionId);
  const process = (await readProcesses(deps, runtime, signal)).find((found) => found.id === processId);
  if (!process) throw processGone();
  if (process.query === null) throw nothingRunning();
  const dialect = runtime.dialect();
  const statements = summarize(process.query, dialect.sqlToolsDialect);
  const [statement] = statements;
  if (process.queryTruncated || statements.length !== 1 || !statement) throw oneStatement();

  const key = `job:explain-running:${randomUUID()}` as const;
  const gate = await deps.safety.check({
    connectionId,
    sessionKey: key,
    statements: summarize(dialect.explain(statement.sql), dialect.sqlToolsDialect),
    origin: 'app',
  });
  // The app's own reads are allowed or refused, never confirmed.
  if ('status' in gate)
    throw suiteError('INTERNAL', 'The plan of a running statement asked for a confirmation.');

  try {
    const session = await deps.connections.session(connectionId, key, {
      database: process.database ?? runtime.defaultDatabase(),
    });
    const readOnly = readOnlyStatements(runtime.config.engine)?.(true, false) ?? [];
    if (readOnly.length > 0)
      await session.exclusive('app', async (_driver, tools) => {
        for (const sql of readOnly) await tools.exec(sql, signal);
      });
    return { plan: await planOn(deps, session, statement.sql, { analyze: false, signal, origin: 'app' }) };
  } finally {
    await deps.connections.closeSession(connectionId, key, 'rollback').catch(() => undefined);
  }
}
