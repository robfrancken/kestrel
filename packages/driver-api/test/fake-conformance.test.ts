import { runConformanceSuite } from '../src/conformance';
import { fakeSql } from '../src';
import { createFakeFixture } from './fake.fixture';

// FakeDriver runs the whole shared suite (WP 0.2 acceptance criterion 5). It needs no Docker, so unlike the real
// drivers' *.conformance.test.ts files this one runs in `pnpm test`.
const { fixture } = createFakeFixture();

runConformanceSuite(fixture, {
  env: { label: 'in-memory', host: null, port: null, user: null, password: null, tempDir: null },
  databaseName: 'suite_2610020000fake_conformance',
  // A fake statement is always one statement; its JSON trailer may contain semicolons.
  splitStatements: (sql) => [sql],
  notice: { sql: fakeSql.notice('hello from fake'), message: 'hello from fake' },
  setTimeZoneSql: (zone) => `SET TIME ZONE '${zone}'`,
  introspectionStatements: true,
  bulkTables: true,
  socketFactory: true,
});
