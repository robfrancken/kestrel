# @suite/driver-duckdb

The DuckDB driver (WP 5.4), on `@duckdb/node-api` 1.5.6-r.2, pinned exactly. WP 5.4 PR 4 adds the dialect, plans and
the descriptor, and PR 5 registers the driver in the core.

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
connection.

## Values

Exact numbers (`HUGEINT`, `DECIMAL`), times as DuckDB writes them, `TIMESTAMP WITH TIME ZONE` in UTC, and `LIST`,
`ARRAY`, `STRUCT`, `MAP` and `UNION` as JSON text. Query results have no source column, so they aren't editable; table
pages are.

## Tests

DuckDB runs in process, so every test uses a real database and needs no Docker: `pnpm test:unit packages/driver-duckdb`.
