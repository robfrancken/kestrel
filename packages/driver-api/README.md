# @suite/driver-api

The driver API of spec 02 §7: the interfaces every database engine implements, an in-memory `FakeDriver` for tests, and the shared conformance suite. Runs in the core process. Imports only `@suite/contracts`.

## Public API

| Export                                                           | What it is                                                                                                                                                                                                                                                                                                                       |
| ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DriverDescriptor`, `ServerInfo`                                 | What a driver package offers: `info`, `parseUrl`, `createDialect`, `connect`, `cancel`, `capabilitiesFor` (02 §7.1), and the optional methods below                                                                                                                                                                              |
| `ConnectParams`                                                  | Resolved connection parameters; the core fills in secrets, tunnels and file contents first (02 §7.2). `socketFactory` and `fetch`, when set, are the core's egress gate: see below                                                                                                                                               |
| `DriverSession`, `ExecuteOptions`, `ExecuteResult`               | One live connection. `execute` runs exactly one statement and streams rows with backpressure (02 §7.3); `onProgress` passes on the server's progress, where the server reports it (ClickHouse, 2.46.0)                                                                                                                           |
| `Introspector`                                                   | Catalog queries: databases, schemas, objects, table structure, DDL, completion data (02 §7.4). Optional: `tables(scope)`, every table and view of a scope at once (below)                                                                                                                                                        |
| `IntrospectOptions`, `IntrospectionStatement`, `reportStatement` | The optional last argument of every introspector method. `onStatement` receives each catalog statement the call sends (text with placeholders, start, duration, row count, error) for the console log (SQL-12). `reportStatement(opts, sql, run, rowCount)` runs one query and reports it                                        |
| `Dialect`                                                        | Deterministic SQL generation: quoting, literals, SELECT/COUNT with filters, row changes, DDL (02 §7.5). Optional: `security(op)` (role and grant statements, each with a `display` text that masks passwords) and `kill(target)` (the statement that ends a session's query or the session). Schema diff drops use `structure()` |
| `SqlDialect`                                                     | The `@suite/sql-tools` dialect ids, re-declared because this package may import only contracts. A type test in `@suite/core` keeps them identical.                                                                                                                                                                               |
| `ConformanceFixture`, `TestEnv`                                  | What each driver's `test/conformance.fixture.ts` supplies (02 §7.6)                                                                                                                                                                                                                                                              |
| `createFakeDriver(options)`                                      | An in-memory, Postgres-like driver. Returns `{ descriptor, server }`                                                                                                                                                                                                                                                             |
| `FakeServer`                                                     | The fake's data and test knobs: `options.latencyMs`, `options.bulkTables`, `failures.connect`, `failures.execute`, `dropAllSessions()`, `rows(db, schema, table)`, `openSessions()`                                                                                                                                              |
| `createFakeDialect(engine?)`, `fakeSql`                          | The fake's dialect, and fake-only statements: `sleep`, `notice`, `generate`, `createView`                                                                                                                                                                                                                                        |

### FakeDriver

FakeDriver behaves like a small Postgres: sessions are bound to one database, DDL is transactional, an error inside a transaction leaves it `failed`, errors carry SQLSTATE codes, rows stream in `batchSize` batches and each `onRows` is awaited, and `cancel` goes through an auxiliary session (`SELECT fake_cancel('<backendId>')`). Its dialect writes readable SQL followed by one line, `-- fake:<json>`, which is what the engine executes; plain SQL is limited to `BEGIN`/`COMMIT`/`ROLLBACK`, `SET TIME ZONE`, `EXPLAIN`, `SELECT <literal> [AS name], …` and the `fake_*` functions. It doesn't enforce foreign keys or check constraints. Each introspector call reports one statement, `SELECT fake_introspect('<method>')`, to `onStatement`. It has every optional method and declares every feature: plans are built from its own tables (ANALYZE runs the statement), the process list shows its open sessions, its dialect's `kill` writes `fake_cancel` or `fake_terminate` with the id as a literal, and roles and grants are server-wide and outside transactions, with `postgres` there from the start. It keeps no passwords, only whether one was set.

### Optional methods (WP 4.1)

For Visual EXPLAIN, server activity and users (WPs 5.9–5.11), a descriptor may have `explainPlan`, `processList`, `locks`, `serverStatus`, `serverVariables`, `principals` and `privileges`, and its dialect `security` and `kill`. The UI can't see methods, so a driver declares each one it has in `capabilities.features` (`DRIVER_FEATURES` in contracts: `explainAnalyze` is `explainPlan` with `analyze: true`, `securityDdl` is `dialect.security`, `killProcess` is `dialect.kill`). They take the session to run on and an optional `IntrospectOptions`, like the introspector. `explainPlan` without `analyze` never runs the statement, and every dialect's `explain()` stays plan-only. Nothing a driver does here changes the server on its own: `kill` and `security` only build SQL, with ids, names and values through `literal()` and `quoteIdentifier()`, and the core gates that SQL under the `admin` safety origin before it runs it. The plan of another session's statement is the core's: it takes the text from `processList`, splits it, and plans it with `explainPlan` only when it is one whole statement. `processList` marks the calling session `own` (the core marks its other sessions) and cuts `query` to `PROCESS_QUERY_MAX_BYTES`, setting `queryTruncated`. A principal's `attributes` never hold a password or its hash; the `principals` conformance group checks.

### Bulk table introspection (WP 5.12)

`Introspector.tables?(scope)` returns every table, view and materialized view of one scope, each exactly as `table(ref)` returns it for the ref `objects()` lists, in any order. It sends a fixed number of catalog statements however many tables the scope holds (one query per kind of fact, grouped by table in the driver), never a set per table, and reports them through `onStatement` like every introspector method. Schema diff loads whole schemas with it; without it the core falls back to `objects()` and then `table()` for each one. FakeDriver has it unless the server is made with `bulkTables: false`, which tests use to take the core's per-table path.

### Sockets from the egress gate

`ConnectParams.socketFactory?: () => Socket` (suite principles §3.2) returns a new, unconnected `net.Socket` whose `connect()` the core's egress gate checks and records. A driver that opens TCP connections must use it for every one when it's set: the session itself, protocol-level cancel requests and the auxiliary sessions `cancel` opens. TLS upgrades run over the same socket. Unset (external tools, older cores), the driver opens its own sockets; Unix-socket connections (`socketPath`) never use it.

- `pg`: pass it as `stream` (pg calls `stream.connect(port, host)` itself); for a cancel request, `new pg.Connection({ stream: params.socketFactory() })`.
- `mysql2`: `stream: () => { const s = params.socketFactory(); s.connect(port, host); return s; }`.

FakeDriver opens no sockets: when the factory is set, each `connect` takes one socket from it and destroys it unconnected, so the conformance group can count it.

### HTTP through the egress gate

`ConnectParams.fetch?: (url: string, init: RequestInit) => Promise<Response>` (suite principles §3.2, WP 5.7) is the core's egress gate for drivers that speak HTTP: https, or plain http to a loopback host; every redirect hop checked before it's followed; credential headers dropped on a change of origin; and errors that never carry the URL. A driver that speaks HTTP sends every request through it, cancels and auxiliary sessions included, and refuses to connect when it isn't set: it never falls back to the global `fetch`, which `suite/no-raw-network` bans anyway. A client library that takes a custom fetch gets an adapter (for `@libsql/hrana-client`, which calls its fetch with a `Request`: `(request) => params.fetch(request.url, { method, headers, body, signal })`).

FakeDriver speaks no HTTP. Made with `createFakeDriver({ speaksHttp: true })` (as the conformance fixture is), each `connect` sends one request through `fetch` when it's set and ignores the answer, so the conformance group can count it. By default it sends none: the core hands every driver the gate's `fetch`, and a request to a host no connection names would be refused.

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
  bulkTables: true, // the introspector has tables(): without it the bulkTables group is skipped as not supported
  socketFactory: true, // the driver opens its TCP connections through ConnectParams.socketFactory
  fetch: true, // the driver sends its HTTP requests through ConnectParams.fetch, which paramsFor sets
  skip: { ddlRoundTrip: 'reason shown in the report' },
  // Single cases of a group the engine can't do; the rest of the group runs (CONFORMANCE_CASES). For an engine
  // without cascading foreign keys, suite_orders' key has no delete action, and the suite checks that instead.
  // errors.unknownDatabase: the engine accepts any database name at connect (CockroachDB). For an engine that can't
  // add a plain index (ClickHouse), structure.addIndex checks that the dialect refuses an added plain index with
  // UNSUPPORTED; for one without foreign keys or unique constraints, introspection.foreignKeys and
  // introspection.uniques check that suite_orders and suite_customers report none (the fixture creates none). The
  // bulkTables group's extra tables then have no index or foreign key either.
  skipCases: {
    'structure.addForeignKey': 'reason shown in the report',
    'introspection.foreignKeyCascade': 'reason shown in the report',
    'errors.unknownDatabase': 'reason shown in the report',
    'structure.addIndex': 'reason shown in the report',
    'introspection.foreignKeys': 'reason shown in the report',
    'introspection.uniques': 'reason shown in the report',
  },
});
```

It creates the database through the fixture, runs `setupSql`, runs the groups in `CONFORMANCE_GROUPS` order (connect, errors, streaming, cancel, typeSamples, literals, nullVsEmpty, introspection, bulkTables, introspectionStatements, ddlRoundTrip, filters, count, rowChanges, structure, transactions, readOnly, notices, timestamps, features, explainPlan, activity, principals, bindParameters, socketFactory, fetch), and drops the database. The `features` group checks that `capabilities.features` and the optional methods agree; in `explainPlan`, `activity` and `principals`, each test skips as not supported unless the driver declares its feature. `explainPlan` checks that a planned INSERT adds no row, and `principals` creates and drops a role named `suite_conf_<random>`. The filter, count, row-change and structure groups create their own probe tables through the driver's dialect, so the fixture only provides the standard objects of 02 §7.6. The `bulkTables` group runs whenever the introspector has `tables()`, and fails without it when the driver passes `bulkTables: true`: every table and view of the scope comes back once, matching `objects()`; each equals `table(ref)` (`referencedBy` in any order, and only the keys of `info`, whose statistics may move between calls); and with 20 more tables in the scope, each with an index and a foreign key, the call sends exactly as many statements as before. It needs `introspectionStatements: true` for that last test, and drops the tables it added. The `bindParameters` group runs only when the dialect declares `parameterStyle` (WP 4.1, for WP 5.13): it binds each type sample to a placeholder (`?` or `$1`) and expects it back unchanged, and binds strings that look like SQL. Without `parameterStyle` the core inlines values with `literal()`, and the group is skipped. The `socketFactory` group runs only with `socketFactory: true`: it connects, cancels and aborts with a counting factory and watches `net.Socket.prototype.connect`, so any socket the driver opens itself fails it. The `fetch` group runs only with `fetch: true`, and wraps the `fetch` the fixture's `paramsFor` sets: it connects (expecting at least one request through `params.fetch`), runs statements, introspection and a second session, cancels and aborts, and watches the global `fetch`, so any request the driver sends itself fails it. A global `fetch` that the fixture's own `fetch` makes is the driver's request passing through, not a stray. The suite relies on `suite_customers` having an integer primary key and a unique `email` (unless `introspection.uniques` is declared), and on `suite_types` having an increasing integer `id`.

Name driver test files `*.conformance.test.ts`: `pnpm test` skips them because they need Docker. FakeDriver's own run is `test/fake-conformance.test.ts`, which `pnpm test` includes.

## Tests

`pnpm vitest run packages/driver-api`
