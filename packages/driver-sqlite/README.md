# @suite/driver-sqlite

The SQLite driver (spec 02 §7, WP 1.3). Runs in the core process; `packages/core/src/drivers/sqlite.ts` registers it.

## Public API

`sqliteDescriptor`, `sqliteInfo`: a `DriverDescriptor` from `@suite/driver-api`, and its `DriverInfo`.

| Descriptor member | What it does                                                                                                                                                                       |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `info`            | Fields `file` (open or create), `options.create` (false), `options.foreignKeys` (on), `options.busyTimeoutMs` (5000); scheme `sqlite`; extensions `sqlite`, `sqlite3`, `db`, `db3` |
| `parseUrl`        | `sqlite:///abs/path.db`, `sqlite://relative.db`, `sqlite:///C:/x.db`, `sqlite::memory:`, or a plain path. `?create=`, `?foreignKeys=`, `?busyTimeoutMs=` fill the options          |
| `connect`         | Starts a session: a worker thread that opens the file                                                                                                                              |
| `cancel`          | Terminates the session's worker (no auxiliary session)                                                                                                                             |
| `createDialect`   | The SQLite dialect                                                                                                                                                                 |
| `capabilitiesFor` | The defaults; `returning: 'none'` before SQLite 3.35                                                                                                                               |
| `explainPlan`     | The statement's `EXPLAIN QUERY PLAN` as an `ExplainPlan` (WP 5.9, feature `explainPlan`; see "Plans")                                                                              |

## Sessions are worker threads

Each session owns one `worker_threads` worker, and the worker owns one `better-sqlite3` database. Everything that touches SQLite runs in the worker: statements and introspection queries. The main thread (the core's event loop) only passes messages, so a long query never blocks it.

- **Opening.** `fileMustExist` unless `options.create`; read-only sessions open the file `readonly` and set `PRAGMA query_only = ON` (a read-only `:memory:` session gets `query_only` only). Busy timeout and `PRAGMA foreign_keys` come from the options. The journal mode is never changed. `~` expands to the home folder; relative paths resolve against the app's working directory.
- **Running a statement.** `stmt.reader` decides between `iterate()` and `run()`. Rows go to the main thread in `batchSize` batches, and the worker reads the next batch only after the main thread acknowledges the last one, once `onRows` has settled. That ack is the backpressure: only one batch is ever in flight. If `onRows` fails, the stream stops and `execute` rejects with that failure.
- **Values.** `safeIntegers(true)`: integers are numbers within ±(2^53 − 1), `{ $t: 'bigint' }` beyond. REAL is a number, and ±Infinity becomes `{ $t: 'other' }`. TEXT is a string. A BLOB is `{ $t: 'bytes' }` with every byte, which the core's result store shows as a `binary` preview. Text in DATE, TIME, DATETIME/TIMESTAMP and JSON columns is tagged, and 0/1 in BOOLEAN columns become false/true.
- **Column kinds** come from the declared type's name first (BOOL, DATETIME, DATE, TIME, JSON, UUID, BIGINT), then SQLite's affinity rules. A column with no declared type takes the storage class of the first row's value. `source` is the table and column `stmt.columns()` reports.
- **Transaction state** is `db.inTransaction` after each statement. SQLite has no failed-transaction state, so it is `idle` or `active`.

### Cancel

`cancel` terminates the session's worker and rejects whatever is running with `CANCELLED` at once. The next call starts a new worker. If a transaction was open, it is rolled back with the old connection, the cancelled statement's `onNotice` says so, and the state is `idle`. With nothing running, `cancel` does nothing. A cancelled `:memory:` session starts with an empty database.

`better-sqlite3` has no way to interrupt SQLite. Terminating a worker stops a statement only when it next hands a row back to JavaScript, which a row-returning query does continually (measured: 22 ms). A statement that runs entirely in native code, such as an aggregate over a huge recursive CTE or a big `INSERT … SELECT`, keeps its abandoned thread busy until SQLite finishes. The session moves on immediately either way.

To make sure a cancelled write never lands, a write that runs outside a transaction is wrapped in `BEGIN … COMMIT` inside the worker. Termination prevents the `COMMIT`, and better-sqlite3's cleanup hook closes the connection, which rolls it back. Until the abandoned thread finishes, it may still hold a read lock (or, for a write, a write lock), so writers in other sessions can see "database is locked".

### How the worker is built

`src/worker/worker.ts` imports only Node built-ins, `better-sqlite3`, and local files by their `.ts` name (`values.ts`, `columns.ts`; everything else is type-only):

- **Tests:** Node runs the TypeScript source directly (type stripping, Node ≥ 22.18).
- **The app:** `apps/desktop/electron.vite.config.ts` builds it as the main-process entry `sqlite-worker`, next to the core bundle. `workerFile()` in `src/worker/client.ts` looks for `sqlite-worker.js` beside the bundle (or one folder up, for chunks) and falls back to the source.
- **Packaged:** the worker loads from inside the asar, with the native module unpacked. `apps/desktop/test/packaged.e2e.ts` proves this by opening a new SQLite file through `connections.test`.

## Errors

| SQLite                                                               | SuiteError                                                                                                                                                               |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `SQLITE_CANTOPEN`                                                    | `NOT_FOUND` when the file (or, with `create`, its folder) is missing; otherwise `IO_ERROR`                                                                               |
| `SQLITE_NOTADB`                                                      | `IO_ERROR`                                                                                                                                                               |
| `SQLITE_BUSY*` / `SQLITE_LOCKED*`                                    | `QUERY_ERROR`, retryable, with a hint that another connection holds a lock: a query tab with an open transaction, or another program                                     |
| `SQLITE_READONLY*`                                                   | `READ_ONLY_VIOLATION`                                                                                                                                                    |
| `unknown function: libsql_vector_idx()`, `no such function: vector…` | `QUERY_ERROR`, with a hint: the file uses libSQL's vector index or functions, so open it through a libSQL server (`turso dev --db-file <file>`) with a libSQL connection |
| Syntax errors and everything else                                    | `QUERY_ERROR` with `engineCode`; a `position` from the `near "…"` / `unrecognized token` snippet, or the end for `incomplete input`                                      |

## Introspection

Everything comes from `sqlite_schema` and pragma table-valued functions (`table_xinfo`, `index_list`, `index_xinfo`, `foreign_key_list`, `table_list`) (each query is reported to `opts.onStatement` for the console log, SQL-12):

- **Objects.** Tables, views, triggers and indexes, without `sqlite_%`, and without libSQL's own tables: `libsql_%`, and each vector index's `<index>_shadow` table and `<index>_shadow_idx` index (the vector index itself is listed). Autocomplete leaves out the same tables.
- **Columns.** Hidden and generated columns. `autoIncrement` marks a rowid alias (`INTEGER PRIMARY KEY`).
- **Indexes.** `CREATE INDEX` indexes, with expressions and `WHERE` predicates read from their SQL.
- **Constraints.** UNIQUE constraints go in `uniques`.
- **Read from the stored `CREATE TABLE` text** with the `sql-tools` tokenizer, because no pragma reports them: checks, generated expressions, collations and constraint names. Unnamed checks are `<table>_check_<n>`, unnamed foreign keys `<table>_fk_<n>`.
- **`ddl()`** is the stored SQL, plus a table's indexes and triggers.
- **`databases()`** is `['main']`.
- **`info`** has the page count and size, file size, journal mode, SQLite version, and whether the table is `WITHOUT ROWID` or `STRICT`.
- **`estimateCount`** uses `sqlite_stat1` after `ANALYZE`, otherwise `max(rowid)`.

## Plans

`explainPlan` (WP 5.9) sends `EXPLAIN QUERY PLAN <sql>` through `execute`, so better-sqlite3's `prepare` refuses a second statement, and reports it to `opts.onStatement`. EXPLAIN QUERY PLAN never runs the statement.

- **No ANALYZE.** SQLite has none, so the driver declares `explainPlan` without `explainAnalyze`, and `analyze: true` answers `UNSUPPORTED` before anything runs.
- **No PRAGMA.** SQLite applies a PRAGMA's setting while it prepares the statement, so `EXPLAIN QUERY PLAN PRAGMA query_only = OFF` would change the session without running anything. A PRAGMA answers `UNSUPPORTED`.
- **The tree.** `normalizeSqlite` hangs each row under its `parent`, below a synthetic `QUERY PLAN` root, with node ids in pre-order. The leading upper-case words are the `type` (`SCAN`, `SEARCH`, `USE TEMP B-TREE`, `MATERIALIZE`, `MERGE`, …) and the rest is the `detail`. `fullScan` marks a `SCAN` without `USING … INDEX`, unless its source is one SQLite makes itself (a constant row, a VALUES list, a subquery). Counts, costs and timings are null: SQLite reports none. `raw` is the tree as the sqlite3 shell draws it.
- **Relations.** A SCAN or SEARCH shows the alias when the statement gives one, so the driver first turns an alias back into its table with the statement's own sources (`@suite/sql-tools`' `resolveSources`). An alias given to two different tables (in different subqueries) stands for neither. It then reads the tables and views (`introspector.objects`, reported too) and looks the name up the way SQLite does: ASCII case-insensitive, `main.` optional. A CTE or a subquery finds nothing, so its `relation` is null.

**Comments.** SQLite has none, so this driver keeps them as `/* … */` comments in the stored `CREATE TABLE` text. One right after the opening parenthesis is the table's; one at the end of a column definition is the column's. A `*/` in the text is written `*\/`. The dialect writes them that way, and `setComment` rebuilds the table.

## Dialect

- **Quoting and literals.** Identifiers are `"`-quoted. Strings use `''` doubling, and NUL goes through `char(0)`. Blobs are `X'…'`, booleans `1`/`0`, infinities `±9e999`. `{ $default: true }` becomes the column's default, because SQLite has no `DEFAULT` keyword in expressions; INSERT leaves those columns out, or uses `DEFAULT VALUES`.
- **Queries.** `LIMIT … OFFSET …`. `rowChanges` adds `RETURNING *` on request, and `explain()` is `EXPLAIN QUERY PLAN`.
- **`contains`, `startsWith` and `endsWith`** use `LIKE … ESCAPE '\'`. **SQLite's `LIKE` ignores case for ASCII letters only**: `'ET'` matches `Beta`, but `'école'` doesn't match `ÉCOLE` (`test/dialect.test.ts`).
- **`structure()`** uses native statements where SQLite allows them: `ALTER TABLE … RENAME TO`, `RENAME COLUMN`, `ADD COLUMN` and `DROP COLUMN`, plus `CREATE`/`DROP INDEX`. `ADD COLUMN` needs a nullable column (or one with a constant default) and no comment. `DROP COLUMN` needs a column no key, index, foreign key, check, generated column or trigger uses.
- **Everything else** uses the rebuild from sqlite.org/lang_altertable.html, applying every change of the operation at once:
  1. `PRAGMA foreign_keys = OFF`
  2. `BEGIN`
  3. `CREATE TABLE "new_<table>"`
  4. copy the data
  5. `DROP TABLE`
  6. rename `new_<table>` back, under `PRAGMA legacy_alter_table = ON`, so views that use the table are neither checked nor dropped
  7. recreate the indexes and triggers
  8. a whole-database `foreign_key_check`, run through a temp table with `CHECK (violations = 0)`. A violation, or a "foreign key mismatch", fails that statement before the `COMMIT`.
  9. `COMMIT`
  10. `PRAGMA foreign_keys = ON`

  A rebuild returns `transactional: false` and a warning that names it.

- **What a rebuild keeps:** data, comments, generated columns, collations (including those on index keys), `WITHOUT ROWID`, `STRICT`, and `AUTOINCREMENT` together with its counter in `sqlite_sequence`.
- **Rebuild limits:**
  - **Renames.** A rename that has to ride a rebuild is refused with `INVALID_INPUT` when checks, generated or index expressions, triggers or other tables' foreign keys use the column. The rebuild couldn't rewrite their text, so the user renames the column on its own first; a native `RENAME COLUMN` rewrites every reference.
  - **Views.** They are kept as they are, so a view that uses a dropped column has to be fixed by hand. That is step 9 of SQLite's procedure.
  - **A failed step** leaves the session inside the transaction with `PRAGMA foreign_keys` off. The warning says to `ROLLBACK` and reconnect.
  - **Foreign keys afterwards.** A successful rebuild ends with `PRAGMA foreign_keys = ON`, as the WP specifies, even on a connection that had them off.
- **Not supported:** renaming views, indexes or triggers, `createSchema` and `createDatabase` all fail with `UNSUPPORTED`. `CASCADE` is ignored, with a warning.

## Tests

```bash
pnpm vitest run packages/driver-sqlite                                     # unit tests
pnpm test:integration packages/driver-sqlite                               # conformance, against temp files (no Docker)
SUITE_CAPTURE_EXPLAIN=1 pnpm vitest run packages/driver-sqlite/test/explain.test.ts   # re-capture test/explain/raw/
SUITE_BENCH=1 pnpm vitest run packages/driver-sqlite/test/stream.test.ts   # 1,000,000-row streaming benchmark
```

On an M-series Mac, the benchmark streams 1,000,000 rows (three columns, batches of 5,000, a consumer that pauses every fourth batch) in about 2.4 s. The worst main-thread event-loop delay is 21.7 ms (p99 13.8 ms), and main-thread heap growth is 12 MB.

Conformance skips the bad-password and unknown-database tests (SQLite has neither field), notices (SQLite raises none) and the time-zone test (no session time zone). The run's `splitStatements` puts `CREATE TRIGGER … END` bodies back together until WP 1.4's splitter handles them.
