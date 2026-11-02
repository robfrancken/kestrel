import { runConformanceSuite } from '@suite/driver-api/conformance';
import { splitStatements } from '@suite/sql-tools';
import { CLICKHOUSE_SERVER, testCredentials, testDatabaseName } from '@suite/test-env';

import { createClickhouseFixture } from './conformance.fixture';

// The shared driver conformance suite (spec 02 §7.6, WP 5.5 plan §2.15) against the test environment's ClickHouse 26.8
// (`pnpm test:env:up` first), over plain HTTP to this computer. The requests go to this computer only, so a plain
// fetch stands in for the gate's; the fetch group tells the driver's own requests apart.

runConformanceSuite(
  createClickhouseFixture((url, init) => fetch(url, init)),
  {
    env: {
      label: 'ClickHouse 26.8',
      host: CLICKHOUSE_SERVER.host,
      port: CLICKHOUSE_SERVER.port,
      user: CLICKHOUSE_SERVER.user,
      password: testCredentials().pgPassword,
      tempDir: null,
    },
    databaseName: testDatabaseName('conformance_clickhouse'),
    splitStatements: (sql) => splitStatements(sql, 'clickhouse').map((statement) => statement.text),
    setTimeZoneSql: (zone) => `SET session_timezone = '${zone}'`,
    introspectionStatements: true,
    bulkTables: true,
    fetch: true,
    skip: {
      rowChanges: 'no row edits: ClickHouse’s updates and deletes are asynchronous mutations',
      transactions: 'no transactions',
    },
    skipCases: {
      'structure.addForeignKey': 'ClickHouse has no foreign keys',
      'structure.addIndex': 'ClickHouse has no plain indexes, only data-skipping ones',
      'introspection.foreignKeys': 'ClickHouse has no foreign keys',
      'introspection.uniques': 'ClickHouse has no unique constraints',
    },
  },
);
