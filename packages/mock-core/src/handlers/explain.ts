import { suiteError } from '@suite/contracts';
import { splitStatements } from '@suite/sql-tools';

import { asMockEngine, sqlDialect } from '../fixtures/engines';
import { processList } from '../runtime/activity';
import { defineMockHandlers } from '../runtime/define';
import { checkAnalyze, mockPlan } from '../runtime/explain';
import { summarize } from '../runtime/safety';

// explain.* (WP 4.1 for WPs 5.9 and 5.10). Without `analyze` the statement is only planned, so nothing runs and the
// gate isn't asked; with it the statement runs, so the gate decides as it does for the editor.

const oneStatement = (): Error =>
  suiteError('INVALID_INPUT', 'EXPLAIN takes one statement.', { data: { reason: 'oneStatement' } });

export default defineMockHandlers({
  'explain.plan': ({ connectionId, sessionKey, sql, analyze, confirmationToken }, { mock }) => {
    const engine = asMockEngine(mock.ready(connectionId).server.engine);
    const statements = summarize(sql, engine);
    if (statements.length !== 1) throw oneStatement();
    if (analyze === true) {
      checkAnalyze(engine);
      const gate = mock.tokens.check({
        connectionId,
        sessionKey,
        statements,
        origin: 'editor',
        confirmationToken,
      });
      if ('status' in gate) return gate;
      mock.console({
        connectionId,
        sessionKey,
        origin: 'editor',
        sql: `EXPLAIN ANALYZE ${sql}`,
        startedAt: mock.iso(),
        durationMs: 3,
        status: 'ok',
        rowCount: null,
        rowsAffected: null,
        error: null,
      });
    }
    return { status: 'done' as const, plan: mockPlan(engine, sql, analyze === true) };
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
    return { plan: mockPlan(engine, statements[0].text, false) };
  },
});
