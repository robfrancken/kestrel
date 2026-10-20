import { GRANTS_MAX, PRINCIPALS_MAX, SuiteErrorException, toSuiteError } from '@suite/contracts';

import { serverEngine } from '../runtime/activity';
import { defineMockHandlers } from '../runtime/define';
import { summarizeStatements } from '../runtime/safety';
import { accountsOf, applySecurity, grantsFor, securityDisplay } from '../runtime/users';

// users.* (WP 4.1 for WP 5.11). Apply runs under the `admin` safety origin; the gate, the console log, errors and every
// result see display text only, so a password never leaves the operation that carries it. A failure part-way rejects
// with `data.executedStatements`; MySQL and MariaDB keep what ran (account DDL commits), as the mock does everywhere.

const capped = <T>(list: T[], max: number) => ({ items: list.slice(0, max), truncated: list.length > max });

export default defineMockHandlers({
  'users.list': ({ connectionId }, { mock }) =>
    capped(accountsOf(mock, connectionId, serverEngine(mock.ready(connectionId))).principals, PRINCIPALS_MAX),
  'users.privileges': ({ connectionId, principal, object }, { mock }) => {
    const found = accountsOf(mock, connectionId, serverEngine(mock.ready(connectionId)));
    return capped(grantsFor(found, principal, object), GRANTS_MAX);
  },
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
      transactional: engine === 'postgres',
    };
  },
  'users.apply': ({ connectionId, operations, confirmationToken }, { mock }) => {
    const engine = serverEngine(mock.ready(connectionId));
    const display = operations.map((op) => securityDisplay(engine, op));
    const gate = mock.tokens.check({
      connectionId,
      sessionKey: 'browse',
      statements: summarizeStatements(display.flat(), engine),
      origin: 'admin',
      confirmationToken,
    });
    if ('status' in gate) return gate;
    const found = accountsOf(mock, connectionId, engine);
    const log = (sql: string, error: string | null) =>
      mock.console({
        connectionId,
        sessionKey: 'browse',
        origin: 'admin',
        sql,
        startedAt: mock.iso(),
        durationMs: 2,
        status: error === null ? 'ok' : 'error',
        rowCount: null,
        rowsAffected: null,
        error,
      });
    let executed = 0;
    for (const [index, op] of operations.entries()) {
      const statements = display[index] ?? [];
      try {
        applySecurity(found, op);
      } catch (error) {
        const failure = toSuiteError(error);
        if (statements[0] !== undefined) log(statements[0], failure.message);
        throw new SuiteErrorException({
          ...failure,
          data: { ...failure.data, executedStatements: executed },
        });
      }
      for (const sql of statements) log(sql, null);
      executed += statements.length;
    }
    return { status: 'done' as const, executed };
  },
});
