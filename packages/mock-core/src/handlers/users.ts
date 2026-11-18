import { GRANTS_MAX, PRINCIPALS_MAX, SuiteErrorException, toSuiteError } from '@suite/contracts';

import { serverEngine } from '../runtime/activity';
import { defineMockHandlers } from '../runtime/define';
import { summarizeStatements } from '../runtime/safety';
import {
  accountsOf,
  applySecurity,
  checkOwnAccount,
  grantsFor,
  operationsDigest,
  ownAccountWarnings,
  securityDisplay,
  visibleAccounts,
  withRisk,
} from '../runtime/users';

// users.* (WP 4.1 for WP 5.11). Apply runs under the `admin` safety origin; the gate, the console log, errors and every
// result see display text only, so a password never leaves the operation that carries it. A failure part-way rejects
// with `data.executedStatements`; MySQL and MariaDB keep what ran (account DDL commits), as the mock does everywhere.
// The list marks the connection's own account and says what limits it, and each previewed statement names its
// operation (WP 5.11 PR 1, K2). As the core (WP 5.11 PR 4): each operation's risk raised on the classifier's, no
// destructive change to the connection's own account, a token bound to the operations' digest, and on Postgres a
// failure undoes the whole batch.

const capped = <T>(list: T[], max: number) => ({ items: list.slice(0, max), truncated: list.length > max });

export default defineMockHandlers({
  'users.list': ({ connectionId }, { mock }) => {
    const { accounts, limitedBy } = visibleAccounts(
      mock,
      connectionId,
      serverEngine(mock.ready(connectionId)),
    );
    return { ...capped(accounts.principals, PRINCIPALS_MAX), limitedBy };
  },
  'users.privileges': ({ connectionId, principal, object }, { mock }) => {
    const { accounts } = visibleAccounts(mock, connectionId, serverEngine(mock.ready(connectionId)));
    return capped(grantsFor(accounts, principal, object), GRANTS_MAX);
  },
  'users.preview': ({ connectionId, operations }, { mock }) => {
    const engine = serverEngine(mock.ready(connectionId));
    checkOwnAccount(mock, connectionId, engine, operations);
    const dropWarnings = operations.flatMap((op) =>
      op.kind === 'dropPrincipal' && engine === 'postgres' && op.reassignTo === undefined && !op.dropOwned
        ? [`Objects that ${op.name} owns or has privileges on stop DROP ROLE.`]
        : [],
    );
    const warnings = [...dropWarnings, ...ownAccountWarnings(mock, connectionId, engine, operations)];
    return {
      statements: operations.flatMap((op, operation) =>
        securityDisplay(engine, op).map((display) => ({ display, operation })),
      ),
      warnings,
      transactional: engine === 'postgres',
    };
  },
  'users.apply': ({ connectionId, operations, confirmationToken }, { mock }) => {
    const engine = serverEngine(mock.ready(connectionId));
    checkOwnAccount(mock, connectionId, engine, operations);
    const display = operations.map((op) => securityDisplay(engine, op));
    const of = display.flatMap((statements, index) => statements.map(() => index));
    const sessionKey = 'job:users';
    const gate = mock.tokens.check({
      connectionId,
      sessionKey,
      statements: withRisk(summarizeStatements(display.flat(), engine), of, operations, engine),
      origin: 'admin',
      params: operationsDigest(operations),
      confirmationToken,
    });
    if ('status' in gate) return gate;
    const found = accountsOf(mock, connectionId, engine);
    // Postgres runs the batch in one transaction: a failure leaves the accounts as they were.
    const transactional = engine === 'postgres';
    const before = transactional
      ? structuredClone({ principals: found.principals, grants: found.grants })
      : null;
    const log = (sql: string, error: string | null) =>
      mock.console({
        connectionId,
        sessionKey,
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
        if (before) Object.assign(found, before);
        throw new SuiteErrorException({
          ...failure,
          data: { ...failure.data, executedStatements: transactional ? 0 : executed },
        });
      }
      for (const sql of statements) log(sql, null);
      executed += statements.length;
    }
    return { status: 'done' as const, executed };
  },
});
