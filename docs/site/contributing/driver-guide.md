# Writing a driver

A driver teaches {brand} a new database engine. It is a package that implements four interfaces from `@suite/driver-api`, plus a test fixture that lets the shared **conformance suite** check it. When the suite passes, every feature of the app works with your engine: the grid, the editor, structure changes, import and export.

This guide takes you from an empty folder to a driver that passes the suite's `connect` and `typeSamples` groups. Then you add the other groups one at a time.

::: tip Read these alongside
`packages/driver-api/README.md` documents the API. `packages/driver-sqlite` is the smallest real driver, and `packages/driver-api/src/fake` is an in-memory driver written for tests.
:::

## The four interfaces

| Interface          | What it does                                                                                                                                 |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `DriverDescriptor` | What the package offers: `info` (name, connection fields, capabilities), `parseUrl`, `connect`, `cancel`, `createDialect`, `capabilitiesFor` |
| `DriverSession`    | One live connection. `execute` runs **exactly one** statement and streams its rows                                                           |
| `Introspector`     | Catalogue queries: databases, schemas, objects, a table's structure, DDL, completion data                                                    |
| `Dialect`          | Generates SQL: quoting, literals, `SELECT` and `COUNT` with filters, row changes, DDL                                                        |

Drivers run in the core process and may import only `@suite/driver-api`, `@suite/contracts` and `@suite/sql-tools`.

## 1. Create the package

Pick an engine id: lowercase, such as `duckdb`. The steps below call it `<engine>`.

```
packages/driver-<engine>/
  package.json
  tsconfig.json
  README.md
  src/
    index.ts          exports <engine>Descriptor
    info.ts           DriverInfo
    descriptor.ts     DriverDescriptor
    url.ts            parseUrl
    session.ts        DriverSession
    introspector.ts   Introspector
    dialect.ts        Dialect
  test/
    conformance.fixture.ts
    <engine>.conformance.test.ts
```

`package.json`:

```json
{
  "name": "@suite/driver-<engine>",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "exports": { ".": "./src/index.ts" },
  "scripts": { "typecheck": "tsc --noEmit -p tsconfig.json" },
  "dependencies": {
    "@suite/contracts": "workspace:*",
    "@suite/driver-api": "workspace:*",
    "@suite/sql-tools": "workspace:*"
  }
}
```

`tsconfig.json`:

```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": { "lib": ["ES2023", "DOM"], "types": ["node"] },
  "include": ["src", "test"]
}
```

Add the engine's client library with `pnpm --filter @suite/driver-<engine> add '<library>@^<major>'`. It must use a permissive licence (MIT, Apache-2.0, BSD, ISC). Then:

- add `'driver-<engine>': ['driver-api', 'contracts', 'sql-tools']` to `tools/eslint-plugin/src/policy.js`, and `'driver-<engine>'` to the list of packages `core` may import there;
- run `pnpm install`.

## 2. Describe the driver: `DriverInfo`

`info.ts` tells the app how to draw the connection form and what the engine can do. The interface never switches on engine ids; it reads this.

```ts
import type { DriverInfo } from '@suite/contracts';

export const <engine>Info: DriverInfo = {
  engine: '<engine>',
  displayName: 'My Engine',
  icon: '<engine>',
  defaultPort: 5000, // null for file-based engines
  urlSchemes: ['<engine>'],
  fileExtensions: [],
  fields: [
    { key: 'host', label: 'Host', kind: 'text', required: true, group: 'main' },
    { key: 'port', label: 'Port', kind: 'number', required: false, group: 'main', defaultValue: 5000 },
    { key: 'user', label: 'User', kind: 'text', required: false, group: 'main' },
    { key: 'password', label: 'Password', kind: 'password', required: false, group: 'main' },
    { key: 'database', label: 'Database', kind: 'text', required: false, group: 'main' },
  ],
  capabilities: {
    schemas: false, // true when objects live in schemas inside a database (Postgres)
    multipleDatabases: true, // false when a connection is one database (SQLite)
    databaseSwitchInSession: false, // true when a session can switch database (MySQL's USE)
    transactionalDdl: false,
    returning: 'none', // 'full' | 'insertDelete' | 'none'
    cancel: true,
    explain: false,
    columnReorder: false,
    objectKinds: ['database', 'table', 'view'],
    backup: null,
    identifierMaxLength: 63,
    // Leave these out unless the engine lacks them (ClickHouse sets all five):
    // transactions: false, // no BEGIN, COMMIT or ROLLBACK; overrides transactionalDdl and savepoints
    // rowEdits: false, // updates and deletes run later, so the grid never edits rows
    // structureChanges: ['addColumn', 'dropColumn'], // the TableChange kinds the structure editor may offer
    // structureOperations: ['createTable', 'dropObject'], // the StructureOperation kinds it may offer
    // alterColumnParts: ['comment'], // what an alterColumn may change ('type', 'nullable', 'default', 'comment');
    //   with it, the name, autoIncrement and collation never change
  },
};
```

The suite's `errors` group checks error codes only for the fields you declare: it tries a wrong password if there is a `password` field, and an unknown database if there is a `database` field.

## 3. The descriptor

`src/descriptor.ts`:

```ts
import type { DriverDescriptor } from '@suite/driver-api';

import { create<Engine>Dialect } from './dialect';
import { <engine>Info } from './info';
import { cancelRunning, openSession } from './session';
import { parse<Engine>Url } from './url';

export const <engine>Descriptor: DriverDescriptor = {
  info: <engine>Info,
  parseUrl: (url) => parse<Engine>Url(url), // pure, no I/O: '<engine>://user@host:port/db' → { draft, warnings }
  createDialect: (server) => create<Engine>Dialect(server),
  connect: (params, signal) => openSession(params, signal),
  // Stop whatever `target` is running; open an extra session with connectAux() if the engine needs one.
  cancel: (target, connectAux) => cancelRunning(target, connectAux),
  capabilitiesFor: () => <engine>Info.capabilities, // or take `server` and adjust for its version
};
```

`src/index.ts` exports `<engine>Descriptor` and `<engine>Info`.

Leave out parameters you don't use, as `capabilitiesFor` does here: `pnpm lint` rejects unused ones. Until you write them, `parseUrl: () => ({ draft: {}, warnings: [] })` and `cancel: () => Promise.resolve()` are fine stubs; the `connect` and `typeSamples` groups don't use them.

`connect` receives `ConnectParams`. The core has already done the hard parts: secrets are filled in, an SSH tunnel is open (so `host` and `port` point at it), and TLS files are loaded into `ssl.ca`, `ssl.cert` and `ssl.key`. Honour these too:

- `readOnly`: open the session read-only if the engine can.
- `applicationName`: report it to the server if the engine has the concept.
- `connectTimeoutMs`, `statementTimeoutMs`, and the `signal` to give up early.
- `socketFactory`, when it's set: {brand} checks and lists every connection it makes (Settings → Network), so a driver that opens TCP connections takes every socket from `params.socketFactory()` (an unconnected `net.Socket`) instead of making its own. That includes cancel requests and the extra sessions `cancel` opens. A Unix socket (`socketPath`) doesn't use it. With `pg`, pass it as `stream`; with `mysql2`, `stream: () => { const s = params.socketFactory(); s.connect(port, host); return s; }`.
- `fetch`, for a driver that speaks HTTP instead of opening sockets: every request goes through `params.fetch(url, init)`, which {brand} checks and lists the same way. It allows HTTPS, and plain HTTP only to this computer. A driver refuses to connect without it rather than use the global `fetch`, and hands it to its client library's custom-fetch option.

## 4. Sessions

A `DriverSession` has `server` (`version`, `versionNumber`, `flavor`), `backendId` (for cancel, or null), its `introspector`, and these methods:

| Method                                   | Rules                                                                           |
| ---------------------------------------- | ------------------------------------------------------------------------------- |
| `execute(sql, opts)`                     | Runs exactly one statement. See below.                                          |
| `transactionState()`                     | `'idle'`, `'active'`, `'failed'` (an error inside a transaction) or `'unknown'` |
| `currentDatabase()`                      | The database the session is in, or null if the engine has none                  |
| `currentSchema()`                        | The current schema, or null when `capabilities.schemas` is false                |
| `useDatabase?(name)`, `setSchema?(name)` | Only when the engine supports switching                                         |
| `isAlive()`                              | False once closed or dropped                                                    |
| `close()`                                | Closes the connection; `isAlive()` is false afterwards                          |

### `execute`

```ts
async execute(sql, opts) {
  // 1. Run the statement. Reject with suiteError(…) on failure.
  // 2. For a statement that returns rows, call opts.onColumns(columns) once, before any rows.
  // 3. Send rows in batches of at most opts.batchSize, and await every opts.onRows(batch): that is the
  //    backpressure.
  // 4. Stop and reject with suiteError('CANCELLED', …) when opts.signal aborts.
  // 5. Pass server notices to opts.onNotice?.(message), and the server's progress, if it reports any, to
  //    opts.onProgress?.(progress): at most 4 calls a second, and once at the end (ClickHouse).
  return { returnedRows: true, rowsAffected: null, command: 'SELECT', lastInsertId: null };
}
```

**`rowsAffected`** is how many rows an INSERT, UPDATE, DELETE, MERGE or REPLACE changed, with RETURNING too: when the engine sends rows and no count, count the rows. It's null only for statements that change no rows. An agent's write is rolled back when its driver says null, because its row limit can't be checked.

**Columns** are `ColumnMeta`: `name`, the database's `typeName`, a `kind` (`number`, `bigint`, `decimal`, `boolean`, `text`, `json`, `binary`, `date`, `time`, `timestamp`, `interval`, `uuid`, `array`, `enum` or `other`), `nullable` (or null if unknown) and `source` (the table and column it came from, or null).

**Values** are `CellValue`s, and nothing may be lost or shifted on the way:

| Engine value                | `CellValue`                                                                                                                     |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| NULL                        | `null`                                                                                                                          |
| Booleans, text              | `true`/`false`, a string                                                                                                        |
| Integers within ±(2^53 − 1) | a number                                                                                                                        |
| Larger integers             | `{ $t: 'bigint', v: '9007199254740993' }`                                                                                       |
| Exact decimals              | `{ $t: 'decimal', v: '19.99' }`, digits exactly as returned                                                                     |
| Dates, times                | `{ $t: 'date', v: '2026-09-30' }`, `{ $t: 'time', v: '13:45:00' }`                                                              |
| Timestamps                  | `{ $t: 'timestamp', v: '2026-09-30 14:03:11.123', tz: false }`, as the session returns it, never converted to another time zone |
| JSON                        | `{ $t: 'json', v: '{"a":1}' }`, the raw text                                                                                    |
| Binary                      | `{ $t: 'bytes', base64: '…' }` with every byte; the core makes the preview                                                      |
| Anything else               | `{ $t: 'other', v: '<text>', typeName: '<type>' }`                                                                              |

Call the callbacks through `opts` (`opts.onRows(batch)`) rather than destructuring them: the repository's lint rules reject detached methods.

Turn off any client-library parsing that loses precision or converts time zones.

**Errors** are always `SuiteError`s, made with `suiteError(code, message, extras)` from `@suite/contracts`. Map the engine's errors to these codes:

| Situation                           | Code                                                                                                  |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Wrong user or password              | `AUTH_FAILED`                                                                                         |
| The database doesn't exist          | `DATABASE_NOT_FOUND`                                                                                  |
| Can't reach the server / timed out  | `CONNECTION_REFUSED` / `CONNECTION_TIMEOUT`                                                           |
| TLS failed                          | `TLS_ERROR`                                                                                           |
| The connection dropped              | `CONNECTION_LOST`                                                                                     |
| A statement failed                  | `QUERY_ERROR`, with `position: { offset, line, column }` for syntax errors when the engine reports it |
| Cancelled                           | `CANCELLED`                                                                                           |
| A read-only session refused a write | `READ_ONLY_VIOLATION`                                                                                 |

Never put a password or other secret in an error message.

## 5. The introspector

The introspector answers the explorer, the structure view and autocompletion: `databases()`, `schemas(database)`, `objects(scope, kinds)`, `table(ref)` (a `TableStructure`: columns, keys, indexes, foreign keys, checks), `ddl(ref)`, `completion(scope)`, `types(database)` and `estimateCount(ref)`. Use the engine's catalogues and keep it fast with 10,000 tables or more.

You can return `suiteError('UNSUPPORTED', …)` from methods you haven't written yet; the groups that need them stay skipped until you do.

`tables(scope)` is optional: every table and view of a scope, each as `table(ref)` returns it, in a fixed number of catalogue queries however many tables there are. Schema diff uses it to load whole schemas; without it the app calls `table()` once per table, which is slow on a large schema. Pass `bulkTables: true` to `runConformanceSuite` once you have it.

### Report the SQL you send

The console log shows every statement the app sends, including catalogue queries (SQL-12). Every introspector method takes an optional `IntrospectOptions` last; when it has an `onStatement`, report each catalogue statement the call sends, before the call settles. The easiest way is to wrap each query in `reportStatement` from `@suite/driver-api`:

```ts
import { reportStatement, type IntrospectOptions } from '@suite/driver-api';

async function schemas(database: string | null, opts?: IntrospectOptions) {
  const sql = 'SELECT nspname FROM pg_namespace WHERE nspname <> $1';
  const rows = await reportStatement(
    opts,
    sql,
    () => client.query(sql, ['pg_toast']),
    (r) => r.length,
  );
  // …
}
```

It records the text, start time, duration, row count and error, and does nothing extra without an observer. Report the text with its placeholders, never parameter values, and do no per-row work for the report. The hook is optional: a driver that ignores it still works, but its catalogue queries won't appear in the console log. Pass `introspectionStatements: true` to `runConformanceSuite` to check it.

## 6. The dialect

The dialect generates every piece of SQL the app runs without the user typing it. Its output must be **deterministic**: the same input gives byte-identical SQL.

The `connect` and `typeSamples` groups need only `quoteIdentifier`, `qualify` and `select` (with one sort column, a limit and an offset). Until you reach the other groups, `count`, `rowChanges`, `structure` and `explain` can throw `suiteError('UNSUPPORTED', …)`, `literal` can handle only the values your fixture uses, and `typeCatalog` can return `[]`.

- `quoteIdentifier(name)` quotes every identifier, escaping the quote character.
- `qualify(ref)` gives the quoted, schema-qualified name.
- `literal(value, column?)` escapes for the session's real settings. Refuse values the engine can't store with `INVALID_INPUT`.
- `select({ ref, columns, filters, sort, limit, offset })` and `count({ ref, filters })` build the grid's queries. LIKE-based filters escape `%`, `_` and the escape character.
- `rowChanges(…)` turns grid edits into `INSERT`, `UPDATE` and `DELETE` statements keyed by `keyColumns`.
- `structure(op, current)` turns a structure change into statements, with warnings and whether it can run in a transaction.
- `explain(sql)` and `typeCatalog()` for the type picker.
- `engine`, `sqlToolsDialect` (`'postgres'`, `'mysql'`, `'mariadb'`, `'sqlite'`, `'duckdb'`, `'sqlserver'`, `'cockroachdb'`, `'redshift'`, `'clickhouse'` or `'generic'`) and `formatterLanguage`.

## 7. The conformance fixture

`test/conformance.fixture.ts` exports a `ConformanceFixture`. The suite uses it to set up a test database and check your driver against it.

```ts
import type { ConformanceFixture, ConnectParams, TestEnv } from '@suite/driver-api';

import { <engine>Descriptor } from '../src';

const quote = (name: string): string => `"${name.replaceAll('"', '""')}"`; // the engine's identifier quoting

const params = (env: TestEnv, database: string | null): ConnectParams => ({
  host: env.host, port: env.port, socketPath: null,
  user: env.user, password: env.password, database, file: null,
  ssl: { mode: 'disable', ca: null, cert: null, key: null, servername: null },
  options: {}, readOnly: false, applicationName: 'conformance',
  connectTimeoutMs: 10_000, statementTimeoutMs: null,
});

/** ExecuteOptions for setup statements that return no rows. */
const noRows = {
  signal: new AbortController().signal,
  batchSize: 1,
  onColumns: () => undefined,
  onRows: () => Promise.resolve(),
};

export const fixture: ConformanceFixture = {
  engine: '<engine>',
  descriptor: <engine>Descriptor,
  adminParams: (env) => params(env, null), // a server-level connection for setup
  paramsFor: (env, database) => params(env, database),
  createDatabase: async (admin, name) => {
    await admin.execute(`CREATE DATABASE ${quote(name)}`, noRows);
  },
  dropDatabase: async (admin, name) => {
    await admin.execute(`DROP DATABASE ${quote(name)}`, noRows);
  },
  setupSql: [/* creates the standard objects, below */],
  sleepSql: (seconds) => `SELECT sleep(${seconds})`,
  typeSamples: [
    // Each inserts one row into suite_types; the suite reads `column` back from the row with the highest id.
    { column: 'c_int', insertSql: 'INSERT INTO suite_types (c_int) VALUES (42)', expected: 42, kind: 'number' },
  ],
  bigTableRows: 100_000,
};
```

The suite runs each `setupSql` entry with one `execute` call, so each entry must be exactly one statement.

**The standard objects** that `setupSql` creates:

| Object                    | Shape the suite relies on                                                                                                                                       |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `suite_customers`         | An integer primary key `id`, a unique text `email`, a `name`                                                                                                    |
| `suite_orders`            | References `suite_customers`                                                                                                                                    |
| `suite_types`             | An integer primary key `id` that increases with each insert, and one column per type sample                                                                     |
| `suite_nokey`             | A table with no primary key                                                                                                                                     |
| `suite_big`               | `bigTableRows` rows (at least 100,000)                                                                                                                          |
| `suite_view`              | A view                                                                                                                                                          |
| Where the engine has them | `suite_matview`, `suite_fn`, `suite_proc`, `suite_trg`, `suite_seq`, `suite_mood` (an enum), `suite_other.suite_customers` and a table named `Weird "Name" Tbl` |

**Type samples** should cover every type family the engine has: integers at both edges, big integers, exact decimals, text with accents, booleans, dates, times, timestamps with and without a time zone, JSON and binary. Each `expected` value must be exactly what your session returns.

## 8. The conformance test

`test/<engine>.conformance.test.ts` runs the suite. A name ending in `.conformance.test.ts` keeps it out of `pnpm test`, because it needs a server.

```ts
import { runConformanceSuite } from '@suite/driver-api/conformance';
import { splitStatements } from '@suite/sql-tools';

import { fixture } from './conformance.fixture';

runConformanceSuite(fixture, {
  env: { label: '<engine>', host: '127.0.0.1', port: 5000, user: 'test', password: 'test', tempDir: null },
  databaseName: `conformance_${process.pid}`,
  splitStatements: (sql) => splitStatements(sql, 'generic').map((s) => s.text),
  skip: {
    // Start with only connect and typeSamples, and remove these one at a time:
    errors: 'not yet',
    streaming: 'not yet',
    cancel: 'not yet',
    literals: 'not yet',
    nullVsEmpty: 'not yet',
    introspection: 'not yet',
    introspectionStatements: 'not yet',
    ddlRoundTrip: 'not yet',
    filters: 'not yet',
    count: 'not yet',
    rowChanges: 'not yet',
    structure: 'not yet',
    transactions: 'not yet',
    readOnly: 'not yet',
    notices: 'not yet',
    timestamps: 'not yet',
  },
});
```

For a server in Docker, take `env` from `@suite/test-env` and the per-run database name from its `testDatabaseName('conformance')`, as `packages/driver-postgres` does.

The groups, and what each needs from you:

| Group                     | Checks                                                            | Needs                                                                                  |
| ------------------------- | ----------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `connect`                 | Server info, the current database, closing                        | The descriptor, `connect`, the session basics, `createDatabase`, `setupSql`, `dialect` |
| `errors`                  | Error codes and syntax-error positions                            | Error mapping; `dialect.select`                                                        |
| `streaming`               | `suite_big` arrives in batches, with backpressure                 | `execute` batching                                                                     |
| `cancel`                  | A 30-second `sleepSql` stops within 1 second                      | `cancel`                                                                               |
| `typeSamples`             | Every sample reads back exactly, with the right kind              | Value mapping; `dialect.select` with a sort and limit                                  |
| `literals`                | Quotes, backslashes, NUL, emoji, 1 MB of text survive `literal`   | `dialect.literal`, `quoteIdentifier`                                                   |
| `nullVsEmpty`             | NULL and '' stay different                                        | Value mapping                                                                          |
| `introspection`           | Every standard object, its columns, keys, DDL and completion data | The introspector                                                                       |
| `bulkTables`              | `tables()` matches `table()` in a fixed number of queries         | `introspector.tables`, and the `bulkTables` option                                     |
| `introspectionStatements` | Each introspector call reports the statements it sends            | `IntrospectOptions.onStatement`, and the `introspectionStatements` option              |
| `ddlRoundTrip`            | DDL the introspector returns can recreate the table               | `introspector.ddl`                                                                     |
| `filters`, `count`        | Every filter operator, and counting with filters                  | `dialect.select`, `dialect.count`                                                      |
| `rowChanges`              | Inserts, updates and deletes from the grid                        | `dialect.rowChanges`, `returning`                                                      |
| `structure`               | Creating, changing and dropping columns, indexes and keys         | `dialect.structure`                                                                    |
| `transactions`            | `transactionState` through begin, error and rollback              | Transaction tracking                                                                   |
| `readOnly`                | A read-only session refuses writes                                | `readOnly` in `connect`                                                                |
| `notices`                 | Server notices reach `onNotice`                                   | `onNotice`, and the `notice` option                                                    |
| `timestamps`              | Timestamps don't shift with the session's time zone               | The `setTimeZoneSql` option                                                            |
| `socketFactory`           | Every TCP connection, cancels included, comes from the factory    | `ConnectParams.socketFactory`, and the `socketFactory: true` option                    |
| `fetch`                   | Every HTTP request, cancels included, goes through `params.fetch` | `ConnectParams.fetch`, set by the fixture's `paramsFor`, and the `fetch: true` option  |

Skip a group the engine genuinely can't support, with the reason as its value: the report shows it.

To skip one test and keep the rest of its group, declare it in `skipCases` instead, again with its reason. The cases are `CONFORMANCE_CASES`:

- `structure.addForeignKey`: the engine can't add a foreign key to an existing table.
- `introspection.foreignKeyCascade`: the engine has no cascading foreign keys. The fixture creates `suite_orders`' key with no delete action, and the suite checks that instead.
- `errors.unknownDatabase`: the engine accepts any database name at connect, and errors only when a name resolves (CockroachDB).
- `structure.addIndex`: the engine can't add a plain index (ClickHouse's data-skipping indexes aren't one). The suite checks that the dialect refuses an added plain index with UNSUPPORTED instead, and the `bulkTables` group's extra tables have no index.
- `introspection.foreignKeys`: the engine has no foreign keys. The fixture creates none, the suite checks that `suite_orders` reports none, and the `bulkTables` group's extra tables have none.
- `introspection.uniques`: the engine has no unique constraints. The fixture creates none, and the suite checks that `suite_customers` reports none.

## 9. Run it

Start the engine's server (add it to `test/env` if it's a new one), then:

```sh
pnpm test:integration packages/driver-<engine>
```

A run with only `connect` and `typeSamples` enabled looks like this:

```
✓ driver conformance: <engine> (<engine>) > connect > reports server info and stays alive
✓ driver conformance: <engine> (<engine>) > connect > reports the current database
✓ driver conformance: <engine> (<engine>) > connect > closes a session
✓ driver conformance: <engine> (<engine>) > typeSamples > has type samples
✓ driver conformance: <engine> (<engine>) > typeSamples > round-trips c_int exactly
↓ driver conformance: <engine> (<engine>) > errors (skipped: not yet) > …
```

Then remove one entry from `skip` at a time, and make it pass.

## 10. Register it

Add the driver to the core, which discovers one file per engine:

```ts
// packages/core/src/drivers/<engine>.ts
import { <engine>Descriptor } from '@suite/driver-<engine>';

export default <engine>Descriptor;
```

and add `"@suite/driver-<engine>": "workspace:*"` to `packages/core/package.json`. The engine now appears in the connection form.

## Checklist

- [ ] `pnpm test:integration packages/driver-<engine>` passes, with only genuine skips left.
- [ ] Unit tests for `parseUrl`, value mapping and the dialect run in `pnpm test`.
- [ ] The README lists the public API, the connection options and anything the engine does differently.
- [ ] No secrets in errors or logs.
- [ ] The client library's licence is permissive.
