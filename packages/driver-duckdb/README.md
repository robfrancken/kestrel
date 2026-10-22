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
- turns external access off, allowing only a data file's own path, so `read_csv`, `FROM '<path>'`, `https://` and
  `s3://` reads, `COPY`, `EXPORT`, `ATTACH`, `INSTALL` and `LOAD` all fail in the engine;
- sets TimeZone to UTC and errors to JSON, then locks the configuration. Only `TimeZone`, `threads`, `memory_limit`,
  `default_order`, `default_null_order` and `preserve_insertion_order` stay settable.

The session also refuses `enable_logging()`, `enable_peg_parser()` and their kin: they change the whole instance, and
logging to a file under the lockdown breaks it.

## Values

Exact numbers (`HUGEINT`, `DECIMAL`), times as DuckDB writes them, `TIMESTAMP WITH TIME ZONE` in UTC, and `LIST`,
`ARRAY`, `STRUCT`, `MAP` and `UNION` as JSON text. Query results have no source column, so they aren't editable; table
pages are.

## Tests

DuckDB runs in process, so every test uses a real database and needs no Docker: `pnpm test:unit packages/driver-duckdb`.
