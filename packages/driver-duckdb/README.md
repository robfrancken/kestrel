# @suite/driver-duckdb

The DuckDB driver (WP 5.4), on `@duckdb/node-api` 1.5.6-r.2, pinned exactly. WP 5.4 PR 5 registers it in the core.

## Public API

- `duckdbDescriptor`: the `DriverDescriptor` (info, URL parser, dialect, sessions, cancel and plans).
- `duckdbInfo`: the connection form's one field, `file`, and `options.create`.
- `createDuckdbDialect()`, `connectDuckdb()`, `cancelDuckdb()`, `parseDuckdbUrl()` and `DuckdbSession`.

## What a connection opens

The connection's `file`, already replaced by the core with its grant's real path:

| `file`                                                   | Opens                                                                          |
| -------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `:memory:`                                               | a private in-memory database; each session has its own, as SQLite's `:memory:` |
| `.parquet`, `.csv`, `.tsv`, `.json`, `.jsonl`, `.ndjson` | an in-memory database with one view over the file, named after it              |
| anything else                                            | a DuckDB database file, created only with `options.create`                     |

A process holds one DuckDB instance per file (`src/instances.ts`); sessions are connections on it. A read-only session
(the connection's safe mode) gets `access_mode=READ_ONLY` when it opens the file first, and always refuses writes
itself.

## Locked down

Before any session connects, each instance (`src/lockdown.ts`):

- installs and autoloads no extension, and keeps no persistent secret;
- turns external access off, so reads of any other file (`read_csv`, `FROM '<path>'`, `read_text`, `glob`) and
  `https://` and `s3://` reads fail in the engine, and so do `EXPORT`, `INSTALL` and `LOAD`. The engine still allows
  two places: the connection's own file (a database or a data file), and the instance's own temp folder, which
  DuckDB adds for spilling. So it
  allows `ATTACH ':memory:'`, attaching the data file's own path, and `COPY … TO`, `ATTACH`, `read_text` and `glob`
  inside the temp folder. The safety gate (`opensFiles` in `@suite/sql-tools`) refuses every `ATTACH`, `COPY`,
  `EXPORT`, `IMPORT`, `INSTALL` and `LOAD` statement at every level, so nothing user SQL writes reaches the temp
  folder. Reads there see only DuckDB's own spill files of the same database;
- sets TimeZone to UTC and errors to JSON, then locks the configuration. Only `TimeZone`, which is per session, stays
  settable: threads, memory and ordering are instance-wide, so one session would change another's. Sessions refuse
  `SET GLOBAL` too.

Sessions also refuse calls to `enable_logging()`, `enable_peg_parser()` and their kin, which change the whole
instance (logging to a file under the lockdown breaks it and aborts the process when it closes); to the profiler and
progress-bar pragmas (`PRAGMA enable_profiling`, `enable_profile`, `enable_progress_bar` and their kin), which print
every statement to the core's own output; and to `query()`, `query_table()` and `json_execute_serialized_sql()`,
which run SQL built as text that no check of the typed statement can see (`src/refused.ts`).

A database file whose own views or macros call any of these doesn't open. Nor does a file with a macro named like one
of DuckDB's own functions: a file's macros come before the built-ins, so it could otherwise redefine `duckdb_views()`
and hide its views. The driver reads the catalog only through the system catalog's qualified functions
(`system.main.duckdb_views()`, `system.main.current_database()`), filtered by the opened database's name.

A read-only session refuses `nextval()` and `setval()` in its own statements, since a sequence moves outside any
transaction. A view or macro of the file that calls `nextval()` still moves the sequence when a read-only session
selects from it: the session can't see into it. A file opened read-only from the start refuses that in the engine.

A data file whose path has `*`, `?` or `[` doesn't open: DuckDB's readers take those as a pattern.

A session's `close()` stops its running statement and its catalog queries, and waits for them, so none outlives its
connection. A statement waiting for a consumer that never takes its rows ends `CANCELLED`.

## Statements

One statement per `execute`, so a statement the safety gate didn't classify can't run behind another. DuckDB runs a
`PIVOT` without an `IN` list as two statements, the first one its own, so that is refused too, with a hint to list the
values (`PIVOT t ON col IN ('a', 'b')`). With `RETURNING`, an `INSERT`, `UPDATE` or `DELETE` reports the rows it
returned as the rows it changed.

## Dialect

- Every identifier is quoted, and a name is qualified by its schema only: a connection has one database.
- Typed values are written as DuckDB's typed literals (`DATE '…'`, `TIMETZ '…'`, `INTERVAL '…'`, `from_hex('…')`), or
  cast to the column's own type when there is one. JSON for a `LIST`, `ARRAY`, `STRUCT`, `MAP` or `UNION` column is
  cast from `'…'::JSON`, which builds the nested value. Parameters bind as `$1, $2, …`; a JSON value binds as text, which
  DuckDB casts to a `LIST` or `STRUCT` but not to a `MAP`.
- On an existing table DuckDB can add, change, rename and drop columns, add a primary key to a table without one, add
  and drop indexes and set comments. It can't add or drop a foreign key, check or unique constraint, or drop a primary
  key: those are refused before anything runs. An explicit index blocks every change but adding a column or setting a
  default, which the structure result warns about.
- Foreign keys take only `NO ACTION` and `RESTRICT`: a definition with `CASCADE`, `SET NULL` or `SET DEFAULT` is written
  without it, with a warning.
- An auto-increment column takes its default from a sequence of its own, `<table>_<column>_seq`. A table's DDL creates
  the sequences its defaults call when they're missing, so it runs in an empty database.
- No partial indexes, no `TRUNCATE … RESTART IDENTITY` or `CASCADE`, and only tables and views can be renamed.

## Plans

`explainPlan` runs `EXPLAIN (FORMAT JSON)`, or `EXPLAIN (ANALYZE, FORMAT JSON)`, which runs the statement and which the
core gates as a run. Nodes carry the planner's estimated rows, and, analysed, each operator's rows and its time with its
children's. Sequential scans, table-function scans and the file readers are full scans. DuckDB reports no costs, loops
or buffers.

## Values

Exact numbers (`HUGEINT`, `DECIMAL`), times as DuckDB writes them, `TIMESTAMP WITH TIME ZONE` in UTC, and `LIST`,
`ARRAY`, `STRUCT`, `MAP` and `UNION` as JSON text. Query results have no source column, so they aren't editable; table
pages are.

## Tests

DuckDB runs in process, so every test uses a real database and needs no Docker: `pnpm test:unit packages/driver-duckdb`.
The conformance suite and the 1 GB Parquet check are integration tests, still without Docker:
`pnpm test:integration packages/driver-duckdb`. `test/explain/raw/README.md` says how to capture new plans.
