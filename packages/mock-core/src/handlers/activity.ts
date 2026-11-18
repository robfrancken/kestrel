import { fixtureLocks, fixtureVariables } from '../fixtures/admin';
import {
  kill,
  killSql,
  killStatements,
  killTarget,
  processList,
  rememberListed,
  serverEngine,
  serverStatus,
} from '../runtime/activity';
import { defineMockHandlers } from '../runtime/define';

// activity.* (WP 4.1 for WP 5.10). A kill names only a session the connection listed, never one of its own; its
// statement is classified as the core classifies it, gated under the `admin` safety origin, and its confirmation names
// the session it ends.

export default defineMockHandlers({
  'activity.list': ({ connectionId, includeIdle }, { mock }) => {
    const list = processList(mock, mock.ready(connectionId), includeIdle ?? false);
    rememberListed(mock, connectionId, list.items);
    return list;
  },
  'activity.locks': ({ connectionId }, { mock }) => ({
    items: fixtureLocks(serverEngine(mock.ready(connectionId))),
    truncated: false,
  }),
  'activity.kill': ({ connectionId, processId, mode, confirmationToken }, { mock }) => {
    const open = mock.ready(connectionId);
    const engine = serverEngine(open);
    const process = killTarget(mock, open, processId);
    const sql = killSql(engine, processId, mode);
    const gate = mock.tokens.check({
      connectionId,
      sessionKey: 'browse',
      statements: killStatements(engine, sql, mode),
      origin: 'admin',
      confirmationToken,
    });
    if ('status' in gate) return { ...gate, process };
    const entry = {
      connectionId,
      sessionKey: 'browse',
      origin: 'admin' as const,
      sql,
      startedAt: mock.iso(),
    };
    try {
      kill(mock, open, processId, mode);
    } catch (error) {
      mock.console({
        ...entry,
        durationMs: 1,
        status: 'error',
        rowCount: null,
        rowsAffected: null,
        error: 'denied',
      });
      throw error;
    }
    mock.console({ ...entry, durationMs: 1, status: 'ok', rowCount: null, rowsAffected: null, error: null });
    return { status: 'done' as const };
  },
  'activity.status': ({ connectionId }, { mock }) => serverStatus(mock, mock.ready(connectionId)),
  'activity.variables': ({ connectionId, kind }, { mock }) =>
    fixtureVariables(serverEngine(mock.ready(connectionId)), kind),
});
