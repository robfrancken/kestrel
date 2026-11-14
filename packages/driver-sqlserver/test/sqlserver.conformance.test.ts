import { runConformanceSuite } from '@suite/driver-api/conformance';
import { splitStatements } from '@suite/sql-tools';
import { testCredentials, testDatabaseName } from '@suite/test-env';

import { createSqlserverFixture } from './conformance.fixture';
import { SERVER } from './servers';

// WP 5.3 plan §2.14 (MSSQL-1 to MSSQL-6): the shared driver conformance suite on SQL Server 2022 (`pnpm test:env:up`
// first; WP 5.3 PR 5 adds the server). SQL Server has no session time zone: datetimeoffset carries its own.

if (SERVER !== null)
  runConformanceSuite(createSqlserverFixture(), {
    env: {
      label: SERVER.label,
      host: '127.0.0.1',
      port: SERVER.port,
      user: 'sa',
      password: (testCredentials() as { mssqlPassword?: string }).mssqlPassword ?? null,
      tempDir: null,
    },
    databaseName: testDatabaseName(`conformance_${SERVER.label}`),
    introspectionStatements: true,
    bulkTables: true,
    socketFactory: true,
    splitStatements: (sql) => splitStatements(sql, 'sqlserver').map((s) => s.text),
    notice: { sql: "PRINT N'suite notice'", message: 'suite notice' },
    skip: { timestamps: 'SQL Server has no session time zone; datetimeoffset carries its own offset' },
  });
