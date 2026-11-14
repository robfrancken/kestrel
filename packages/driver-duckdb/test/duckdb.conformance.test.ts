import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { runConformanceSuite } from '@suite/driver-api/conformance';
import { splitStatements } from '@suite/sql-tools';
import { afterAll } from 'vitest';

import { createDuckdbFixture } from './conformance.fixture';

// The shared driver conformance suite (spec 02 §7.6, 04 §3, WP 5.4 plan §2.12) against DuckDB files in a temp folder.
// No Docker: `pnpm test:integration packages/driver-duckdb`.

const tempDir = mkdtempSync(join(tmpdir(), 'suite-duckdb-conformance-'));
afterAll(() => rmSync(tempDir, { recursive: true, force: true }));

runConformanceSuite(createDuckdbFixture(tempDir), {
  env: { label: 'duckdb', host: null, port: null, user: null, password: null, tempDir },
  databaseName: `conformance_${process.pid}`,
  introspectionStatements: true,
  bulkTables: true,
  splitStatements: (sql) => splitStatements(sql, 'duckdb').map((s) => s.text),
  setTimeZoneSql: (zone) => `SET TimeZone = '${zone}'`,
  skip: { notices: 'DuckDB raises no notices' },
  skipCases: {
    'structure.addForeignKey': "DuckDB can't add a foreign key to an existing table",
    // setup-sql.ts creates suite_orders' key with no delete action: the suite checks that it reports none.
    'introspection.foreignKeyCascade': 'DuckDB has no cascading foreign keys',
  },
});
