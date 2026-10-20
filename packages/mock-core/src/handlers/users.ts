import { defineMockHandlers } from '../runtime/define';
import { serverEngine } from '../runtime/activity';
import { summarizeStatements } from '../runtime/safety';
import { accountsOf, applySecurity, securityDisplay } from '../runtime/users';

// users.* (WP 4.1 for WP 5.11). Apply runs under the `admin` safety origin; the gate, the console log and every result
// see display text only, so a password never leaves the operation that carries it.

export default defineMockHandlers({
  'users.list': ({ connectionId }, { mock }) =>
    accountsOf(mock, connectionId, serverEngine(mock.ready(connectionId))).principals,
  'users.privileges': ({ connectionId, principal, object }, { mock }) =>
    accountsOf(mock, connectionId, serverEngine(mock.ready(connectionId))).grants.filter(
      (grant) =>
        (principal === undefined || grant.principal === principal) &&
        (object === undefined ||
          (grant.object.kind === 'object' &&
            grant.object.ref.name === object.name &&
            grant.object.ref.schema === object.schema)),
    ),
  'users.preview': ({ connectionId, operations }, { mock }) => {
    const engine = serverEngine(mock.ready(connectionId));
    const warnings = operations.flatMap((op) =>
      op.kind === 'dropPrincipal' && engine === 'postgres' && op.reassignTo === undefined && !op.dropOwned
        ? [`Objects that ${op.name} owns or has privileges on stop DROP ROLE.`]
        : [],
    );
    return {
      statements: operations.flatMap((op) => securityDisplay(engine, op)).map((display) => ({ display })),
      warnings,
    };
  },
  'users.apply': ({ connectionId, operations, confirmationToken }, { mock }) => {
    const engine = serverEngine(mock.ready(connectionId));
    const display = operations.flatMap((op) => securityDisplay(engine, op));
    const gate = mock.tokens.check({
      connectionId,
      sessionKey: 'browse',
      statements: summarizeStatements(display, engine),
      origin: 'admin',
      confirmationToken,
    });
    if ('status' in gate) return gate;
    const found = accountsOf(mock, connectionId, engine);
    for (const op of operations) applySecurity(found, op);
    for (const sql of display)
      mock.console({
        connectionId,
        sessionKey: 'browse',
        origin: 'admin',
        sql,
        startedAt: mock.iso(),
        durationMs: 2,
        status: 'ok',
        rowCount: null,
        rowsAffected: null,
        error: null,
      });
    return { status: 'done' as const, executed: display.length };
  },
});
