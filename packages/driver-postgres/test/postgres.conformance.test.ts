import { runConformanceSuite } from '@suite/driver-api/conformance';
import { splitStatements } from '@suite/sql-tools';
import { testCredentials, testDatabaseName } from '@suite/test-env';

import { postgresFixture } from './conformance.fixture';
import { SERVERS } from './support';

// The shared driver conformance suite (spec 02 §7.6, 04 §3) on every published Postgres server: 14 and 18 (TLS).

for (const server of SERVERS) {
  runConformanceSuite(postgresFixture, {
    env: {
      label: server.label,
      host: server.host,
      port: server.port,
      user: 'postgres',
      password: testCredentials().pgPassword,
      tempDir: null,
    },
    databaseName: testDatabaseName(`conformance_${server.label}`),
    introspectionStatements: true,
    bulkTables: true,
    socketFactory: true,
    splitStatements: (sql) => splitStatements(sql, 'postgres').map((s) => s.text),
    notice: { sql: `DO $$ BEGIN RAISE NOTICE 'hi'; END $$`, message: 'hi' },
    setTimeZoneSql: (zone) => `SET TIME ZONE '${zone}'`,
  });
}
