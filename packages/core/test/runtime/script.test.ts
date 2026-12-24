import { suiteError } from '@suite/contracts';
import { createFakeDialect } from '@suite/driver-api';
import { describe, expect, it } from 'vitest';

import { runtimeInternals } from '#core/runtime/internals';
import { runScript } from '#core/runtime/table/statements';
import { setupQuery } from '../query/setup';

// runScript (WP 5.11, extracted from structure.apply): statements in one transaction or one at a time, a rollback and
// `data.executedStatements` on failure, and a console entry that shows each statement as its caller says.

const dialect = createFakeDialect();
const create = (name: string): string =>
  dialect.security?.({
    kind: 'createPrincipal',
    principal: { name, kind: 'role', canLogin: false, attributes: {} },
  }).statements[0]?.sql ?? '';

async function setup() {
  const t = await setupQuery();
  const session = await runtimeInternals(t.runtime).connections.session('conn-1', 'job:script');
  const entries = () =>
    t.events.of('console.entry').map(({ payload }) => payload as { sql: string; error: string | null });
  return { ...t, session, entries };
}

describe('runScript', () => {
  it('runs in one transaction, and counts every statement', async () => {
    const t = await setup();
    expect(
      await runScript(t.session, [{ sql: create('a') }, { sql: create('b') }], {
        transactional: true,
        origin: 'admin',
      }),
    ).toBe(2);
    expect(t.entries().map((entry) => entry.sql.split('\n')[0])).toEqual([
      'BEGIN',
      'CREATE ROLE "a" WITH NOLOGIN',
      'CREATE ROLE "b" WITH NOLOGIN',
      'COMMIT',
    ]);
  });

  it('rolls a transaction back on a failure, and says none stayed applied', async () => {
    const t = await setup();
    const error: unknown = await runScript(t.session, [{ sql: create('a') }, { sql: create('postgres') }], {
      transactional: true,
      origin: 'admin',
    }).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: 'QUERY_ERROR', data: { executedStatements: 0 } });
    expect(t.entries().at(-1)?.sql).toBe('ROLLBACK');
  });

  it('runs one at a time otherwise, and says how many stayed applied', async () => {
    const t = await setup();
    const error: unknown = await runScript(
      t.session,
      [{ sql: create('a') }, { sql: create('b') }, { sql: create('postgres') }],
      { transactional: false, origin: 'admin' },
    ).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ data: { executedStatements: 2 } });
    expect(t.entries().some((entry) => entry.sql === 'BEGIN')).toBe(false);
  });

  // Hunt 8 F3: a SQLite rebuild runs `PRAGMA foreign_keys = OFF; BEGIN; …; COMMIT; PRAGMA foreign_keys = ON` itself.
  // The fake's SET TIME ZONE stands in for the setting it changes before BEGIN and restores after COMMIT.
  const ownTransaction = (failing: string) => [
    { sql: "SET TIME ZONE 'UTC'" },
    { sql: 'BEGIN' },
    { sql: create('a') },
    { sql: failing },
    { sql: 'COMMIT' },
    { sql: "SET TIME ZONE 'Europe/Amsterdam'" },
  ];

  it('rolls back the transaction a script opened itself, and still runs what follows its COMMIT', async () => {
    const t = await setup();
    const error: unknown = await runScript(t.session, ownTransaction(create('postgres')), {
      transactional: false,
      origin: 'structure',
    }).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: 'QUERY_ERROR', data: { executedStatements: 0 } });
    expect(t.entries().map((entry) => entry.sql.split('\n')[0])).toEqual([
      "SET TIME ZONE 'UTC'",
      'BEGIN',
      'CREATE ROLE "a" WITH NOLOGIN',
      'CREATE ROLE "postgres" WITH NOLOGIN',
      'ROLLBACK',
      "SET TIME ZONE 'Europe/Amsterdam'",
    ]);
    expect(t.session.state().transaction).toBe('idle');
  });

  it('still runs what follows its COMMIT when a statement before its BEGIN fails', async () => {
    const t = await setup();
    t.fake.server.failures.execute = (sql) =>
      sql === "SET TIME ZONE 'UTC'" ? suiteError('QUERY_ERROR', 'refused') : null;
    const error: unknown = await runScript(t.session, ownTransaction(create('b')), {
      transactional: false,
      origin: 'structure',
    }).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: 'QUERY_ERROR', data: { executedStatements: 0 } });
    expect(t.entries().map((entry) => entry.sql.split('\n')[0])).toEqual([
      "SET TIME ZONE 'UTC'",
      "SET TIME ZONE 'Europe/Amsterdam'",
    ]);
  });

  it('counts the statements that ran when one after its COMMIT fails', async () => {
    const t = await setup();
    t.fake.server.failures.execute = (sql) =>
      sql === "SET TIME ZONE 'Europe/Amsterdam'" ? suiteError('QUERY_ERROR', 'refused') : null;
    const error: unknown = await runScript(t.session, ownTransaction(create('b')), {
      transactional: false,
      origin: 'structure',
    }).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ data: { executedStatements: 5 } });
    expect(t.entries().some((entry) => entry.sql === 'ROLLBACK')).toBe(false);
  });

  it('shows each statement as its caller says, with the error as the caller redacts it', async () => {
    const t = await setup();
    t.fake.server.failures.execute = (sql) =>
      sql.startsWith('CREATE ROLE "b"') ? suiteError('QUERY_ERROR', 'near secret-text') : null;
    await runScript(
      t.session,
      [
        { sql: create('a'), shown: { sql: 'first, as shown', redact: (message) => message } },
        {
          sql: create('b'),
          shown: { sql: 'second, as shown', redact: (message) => message.replace('secret-text', 'x') },
        },
      ],
      { transactional: false, origin: 'admin' },
    ).catch(() => undefined);
    expect(t.entries()).toEqual([
      expect.objectContaining({ sql: 'first, as shown', error: null }),
      expect.objectContaining({ sql: 'second, as shown', error: 'near x' }),
    ]);
  });
});
