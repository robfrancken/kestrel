import { fixtureLocks, fixtureVariables } from '../fixtures/admin';
import { kill, killSql, processList, serverEngine, serverStatus } from '../runtime/activity';
import { defineMockHandlers } from '../runtime/define';
import { summarize } from '../runtime/safety';

// activity.* (WP 4.1 for WP 5.10). A kill runs under the `admin` safety origin.

export default defineMockHandlers({
  'activity.list': ({ connectionId, includeIdle }, { mock }) =>
    processList(mock, mock.ready(connectionId), includeIdle ?? false),
  'activity.locks': ({ connectionId }, { mock }) => fixtureLocks(serverEngine(mock.ready(connectionId))),
  'activity.kill': ({ connectionId, processId, mode, confirmationToken }, { mock }) => {
    const open = mock.ready(connectionId);
    const engine = serverEngine(open);
    const sql = killSql(engine, processId, mode);
    const gate = mock.tokens.check({
      connectionId,
      sessionKey: 'browse',
      statements: summarize(sql, engine),
      origin: 'admin',
      confirmationToken,
    });
    if ('status' in gate) return gate;
    kill(mock, open, processId, mode);
    mock.console({
      connectionId,
      sessionKey: 'browse',
      origin: 'admin',
      sql,
      startedAt: mock.iso(),
      durationMs: 1,
      status: 'ok',
      rowCount: null,
      rowsAffected: null,
      error: null,
    });
    return { status: 'done' as const };
  },
  'activity.status': ({ connectionId }, { mock }) => serverStatus(mock, mock.ready(connectionId)),
  'activity.variables': ({ connectionId, kind }, { mock }) =>
    fixtureVariables(serverEngine(mock.ready(connectionId)), kind),
});
