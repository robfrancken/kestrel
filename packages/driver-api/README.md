# @suite/driver-api

The driver API of spec 02 §7: the interfaces every database engine implements, an in-memory `FakeDriver` for tests, and the shared conformance suite. Runs in the core process. Imports only `@suite/contracts`.

## Public API

| Export                                                           | What it is                                                                                                                                                                                                                                                                                |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DriverDescriptor`, `ServerInfo`                                 | What a driver package offers: `info`, `parseUrl`, `createDialect`, `connect`, `cancel`, `capabilitiesFor` (02 §7.1)                                                                                                                                                                       |
| `ConnectParams`                                                  | Resolved connection parameters; the core fills in secrets, tunnels and file contents first (02 §7.2)                                                                                                                                                                                      |
| `DriverSession`, `ExecuteOptions`, `ExecuteResult`               | One live connection. `execute` runs exactly one statement and streams rows with backpressure (02 §7.3)                                                                                                                                                                                    |
| `Introspector`                                                   | Catalog queries: databases, schemas, objects, table structure, DDL, completion data (02 §7.4)                                                                                                                                                                                             |
| `IntrospectOptions`, `IntrospectionStatement`, `reportStatement` | The optional last argument of every introspector method. `onStatement` receives each catalog statement the call sends (text with placeholders, start, duration, row count, error) for the console log (SQL-12). `reportStatement(opts, sql, run, rowCount)` runs one query and reports it |
| `Dialect`                                                        | Deterministic SQL generation: quoting, literals, SELECT/COUNT with filters, row changes, DDL (02 §7.5)                                                                                                                                                                                    |
| `SqlDialect`                                                     | The `@suite/sql-tools` dialect ids, re-declared because this package may import only contracts. A type test in `@suite/core` keeps them identical.                                                                                                                                        |
| `ConformanceFixture`, `TestEnv`                                  | What each driver's `test/conformance.fixture.ts` supplies (02 §7.6)                                                                                                                                                                                                                       |
| `createFakeDriver(options)`                                      | An in-memory, Postgres-like driver. Returns `{ descriptor, server }`                                                                                                                                                                                                                      |
| `FakeServer`                                                     | The fake's data and test knobs: `options.latencyMs`, `failures.connect`, `failures.execute`, `dropAllSessions()`, `rows(db, schema, table)`, `openSessions()`                                                                                                                             |
| `createFakeDialect(engine?)`, `fakeSql`                          | The fake's dialect, and fake-only statements: `sleep`, `notice`, `generate`, `createView`                                                                                                                                                                                                 |

### FakeDriver

FakeDriver behaves like a small Postgres: sessions are bound to one database, DDL is transactional, an error inside a transaction leaves it `failed`, errors carry SQLSTATE codes, rows stream in `batchSize` batches and each `onRows` is awaited, and `cancel` goes through an auxiliary session (`SELECT fake_cancel('<backendId>')`). Its dialect writes readable SQL followed by one line, `-- fake:<json>`, which is what the engine executes; plain SQL is limited to `BEGIN`/`COMMIT`/`ROLLBACK`, `SET TIME ZONE`, `EXPLAIN`, `SELECT <literal> [AS name], …` and the `fake_*` functions. It doesn't enforce foreign keys or check constraints. Each introspector call reports one statement, `SELECT fake_introspect('<method>')`, to `onStatement`.

## Conformance suite: `@suite/driver-api/conformance`

```ts
import { runConformanceSuite } from '@suite/driver-api/conformance';
import { splitStatements } from '@suite/sql-tools';
import { testDatabaseName } from '@suite/test-env';

runConformanceSuite(fixture, {
  env, // TestEnv for this server
  databaseName: testDatabaseName('conformance'),
  splitStatements: (sql) => splitStatements(sql, 'postgres').map((s) => s.text),
  notice: { sql: "DO $$ BEGIN RAISE NOTICE 'hi'; END $$", message: 'hi' },
  setTimeZoneSql: (zone) => `SET TIME ZONE '${zone}'`,
  introspectionStatements: true, // the driver reports its catalog SQL through IntrospectOptions.onStatement
  skip: { ddlRoundTrip: 'reason shown in the report' },
});
```

It creates the database through the fixture, runs `setupSql`, runs the groups in `CONFORMANCE_GROUPS` order (connect, errors, streaming, cancel, typeSamples, literals, nullVsEmpty, introspection, introspectionStatements, ddlRoundTrip, filters, count, rowChanges, structure, transactions, readOnly, notices, timestamps), and drops the database. The filter, count, row-change and structure groups create their own probe tables through the driver's dialect, so the fixture only provides the standard objects of 02 §7.6. The suite relies on `suite_customers` having an integer primary key and a unique `email`, and on `suite_types` having an increasing integer `id`.

Name driver test files `*.conformance.test.ts`: `pnpm test` skips them because they need Docker. FakeDriver's own run is `test/fake-conformance.test.ts`, which `pnpm test` includes.

## Tests

`pnpm vitest run packages/driver-api`
