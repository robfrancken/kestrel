import { suiteError } from '@suite/contracts';
import { splitStatements } from '@suite/sql-tools';

import { asMockEngine, sqlDialect } from '../fixtures/engines';
import { processList } from '../runtime/activity';
import { sessionState } from '../runtime/connections';
import { defineMockHandlers } from '../runtime/define';
import { checkAnalyze, explainText, exportPlan, mockPlan } from '../runtime/explain';
import { connectionPolicy } from '../runtime/protection';
import { summarize } from '../runtime/safety';

// explain.* (WP 4.1 for WPs 5.9 and 5.10, gating from WP 5.9 PR A, 5.9 plan §2.1). Without `analyze` the statement is
// only planned: the gate judges the plan-only EXPLAIN, a read, so it asks only at confirmAll. With it the statement
// runs, so the gate judges the statement as it does for the editor, and a protected connection always asks.

const oneStatement = (): Error =>
  suiteError('INVALID_INPUT', 'EXPLAIN takes one statement.', { data: { reason: 'oneStatement' } });

export default defineMockHandlers({
  'explain.plan': (
    { connectionId, sessionKey, database, sql, analyze, origin = 'editor', confirmationToken },
    { mock },
  ) => {
    const engine = asMockEngine(mock.ready(connectionId).server.engine);
    const statements = summarize(sql, engine);
    if (statements.length !== 1) throw oneStatement();
    const analyzed = analyze === true;
    if (analyzed) checkAnalyze(engine);
    const gate = mock.tokens.check({
      connectionId,
      sessionKey,
      statements: analyzed ? statements : summarize(explainText(engine, sql), engine),
      origin,
      atLeast: analyzed && connectionPolicy(mock, connectionId).protected ? 'confirm' : undefined,
      confirmationToken,
    });
    if ('status' in gate) return gate;
    if (analyzed)
      mock.console({
        connectionId,
        sessionKey,
        origin,
        sql: `EXPLAIN ANALYZE ${sql}`,
        startedAt: mock.iso(),
        durationMs: 3,
        status: 'ok',
        rowCount: null,
        rowsAffected: null,
        error: null,
      });
    const at = {
      connectionId,
      database: database ?? sessionState(mock, connectionId, sessionKey).database,
      big: mock.scenario.bigPlan,
    };
    return { status: 'done' as const, plan: mockPlan(engine, sql, analyzed, at) };
  },
  // As the core will: the running statement's text from the process list, split, exactly one whole statement, planned.
  'explain.running': ({ connectionId, processId }, { mock }) => {
    const open = mock.ready(connectionId);
    const engine = asMockEngine(open.server.engine);
    const process = processList(mock, open, true).items.find((p) => p.id === processId);
    if (!process) throw suiteError('NOT_FOUND', `No session ${processId} on this server`);
    if (process.query === null) throw suiteError('INVALID_INPUT', 'That session is running nothing.');
    const statements = splitStatements(process.query, sqlDialect(engine));
    if (process.queryTruncated || statements.length !== 1 || statements[0] === undefined)
      throw oneStatement();
    const at = {
      connectionId,
      database: open.info?.currentDatabase ?? open.server.defaultDatabase,
      big: mock.scenario.bigPlan,
    };
    return { plan: mockPlan(engine, statements[0].text, false, at) };
  },
  'explain.export': (params, { mock }) => exportPlan(mock, params),
});
