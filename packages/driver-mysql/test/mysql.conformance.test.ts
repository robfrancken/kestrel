import { runConformanceSuite } from '@suite/driver-api/conformance';
import { splitStatements } from '@suite/sql-tools';
import { testDatabaseName } from '@suite/test-env';

import { createMysqlFixture } from './conformance.fixture';
import { PASSWORD, SERVERS } from './servers';

// WP 1.2 acceptance criterion 1: the shared driver conformance suite on MySQL 8.0, 8.4 and 9, and MariaDB 10.11 and
// 11.8 (`pnpm test:env:up` first). Notices are MySQL warnings, read with SHOW WARNINGS.

for (const server of SERVERS) {
  runConformanceSuite(createMysqlFixture(server.flavor), {
    env: {
      label: server.label,
      host: '127.0.0.1',
      port: server.port,
      user: 'root',
      password: PASSWORD,
      tempDir: null,
    },
    databaseName: testDatabaseName(`conformance_${server.label}`),
    introspectionStatements: true,
    bulkTables: true,
    socketFactory: true,
    splitStatements: (sql) => splitStatements(sql, server.flavor).map((s) => s.text),
    notice: {
      sql: "SELECT CAST('abc' AS SIGNED)",
      message: "Truncated incorrect INTEGER value: 'abc'",
    },
    setTimeZoneSql: (zone) => `SET time_zone = '${zone}'`,
    skip: {
      timestamps:
        'the server converts TIMESTAMP to the session time_zone by design; timezone.integration.test.ts covers it',
    },
  });
}
