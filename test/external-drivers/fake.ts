import { createFakeDialect, createFakeDriver, fakeConformanceFixture, fakeSql } from '@suite/driver-api';

import type { ConformanceFile } from './fixture';

// The fake driver's suite-driver.conformance.json (WP 5.1 PR 7): its own conformance fixture written as the data an
// external driver's folder carries, so the runner can be checked end to end against the fake installed as an
// external driver. It runs every group PR 2's memory run does.

export function fakeConformanceFile(engine = 'fake'): ConformanceFile {
  const fixture = fakeConformanceFixture(createFakeDriver({ engine }));
  const dialect = createFakeDialect(engine);
  const PLACEHOLDER = 'suite_placeholder';
  /** The statement for `PLACEHOLDER`, with its quoted name made the {name} template. */
  const named = (sql: string | undefined): string =>
    (sql ?? '').replaceAll(dialect.quoteIdentifier(PLACEHOLDER), '{name}');
  return {
    engine,
    env: { label: 'fake, installed' },
    params: { user: 'tester', password: '{env.password}', database: '{database}' },
    adminParams: { user: 'tester', password: '{env.password}' },
    createDatabaseSql: named(
      dialect.structure({ kind: 'createDatabase', name: PLACEHOLDER, options: {} }, null).statements[0],
    ),
    dropDatabaseSql: named(
      dialect.structure(
        {
          kind: 'dropObject',
          ref: { connectionId: '', database: null, schema: null, name: PLACEHOLDER, kind: 'database' },
          cascade: false,
        },
        null,
      ).statements[0],
    ),
    setupSql: fixture.setupSql,
    sleepSql: fakeSql.sleep(0).replace('(0)', '({seconds})'),
    setTimeZoneSql: 'SET TIME ZONE {zone}',
    typeSamples: fixture.typeSamples,
    bigTableRows: fixture.bigTableRows,
    options: {
      notice: { sql: fakeSql.notice('hello from fake'), message: 'hello from fake' },
      introspectionStatements: true,
      bulkTables: true,
      skip: {
        socketFactory: 'the fake opens no sockets',
        fetch: 'protocol 1.0 has no fetch',
      },
    },
  };
}
