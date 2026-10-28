# @suite/driver-postgres

The PostgreSQL driver (spec 02 §7, WP 1.1). Runs in the core process; `packages/core/src/drivers/postgres.ts` registers it. Built on `pg` (one `pg.Client` per session), `pg-cursor` and `postgres-array`.

## Public API

| Export                    | What it is                                                                                                                       |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `postgresDescriptor`      | The `DriverDescriptor`: `info`, `parseUrl`, `createDialect`, `connect`, `cancel`, `capabilitiesFor`, `explainPlan` (WP 5.9)      |
| `postgresInfo`            | Its `DriverInfo`: fields (host, port 5432, database, user, password, `options.search_path`, `options.timezone`) and capabilities |
| `parsePostgresUrl`        | `postgres://` and `postgresql://` URLs → a connection draft and warnings                                                         |
| `postgresCapabilitiesFor` | Capabilities for a server version (no procedures before Postgres 11)                                                             |

## What it does

- **URLs.** User and password (percent-decoded), host and port (IPv6 in brackets), database, `sslmode`, `options` (`-c search_path=…`, `-c TimeZone=…`), `host=/path` and percent-encoded socket paths, and `host`, `port`, `user`, `password`, `dbname` query parameters. A multi-host URL keeps the first host and warns. `application_name` is ignored with a warning: the session always identifies itself by `params.applicationName`.
- **Values.** Every type is read as the server's raw text through per-client type parsers; `pg`'s global parsers are never touched. `int8` outside ±(2^53 − 1) is `{ $t: 'bigint' }`, `numeric` is always `{ $t: 'decimal' }`, dates and times are tagged as returned, `timestamptz` is rewritten to UTC (`…+00`) so it never depends on the session's time zone, `bytea` is `{ $t: 'binary' }` with a 64-byte preview, arrays are parsed into tagged elements, enums are text and anything else (network, geometry, money, xml, ranges…) is `{ $t: 'other' }`. Sessions start with `DateStyle=ISO`, `IntervalStyle=postgres` and `bytea_output=hex`.
- **Execute.** One statement per call. Each statement is described first (Parse + Describe, nothing runs), so column types and sources are known before any row arrives; then it runs through a cursor, `batchSize` rows at a time, with each `onRows` awaited before the next read. Statements without rows run the same way, so nothing is buffered whole and nothing runs twice. `source` comes from one `pg_attribute` lookup per result; enum, domain and array types from a cached `pg_type` lookup. `COPY … FROM STDIN` and `COPY … TO STDOUT` are rejected with `UNSUPPORTED`.
- **Engine profiles** (WP 5.6, `src/profiles/`). A profile is what an engine that speaks the Postgres protocol does differently: its startup settings and facts query, how catalog rows come back and the catalog queries themselves (`POSTGRES_CATALOG_SQL`, one record a profile can replace query by query), result-column types, errors, cancel, the dialect and the admin methods. `descriptorFor(id)` builds an engine's descriptor from its profile; a member every profile shares is used as it is, and one that differs dispatches on the session's `server.flavor`. There are three profiles, each exported as a descriptor: PostgreSQL's (`postgresDescriptor`, the driver as it was), CockroachDB's (`cockroachdbDescriptor`) and Amazon Redshift's (`redshiftDescriptor`). While connecting, the server's startup parameters pick the session's profile (`detectProfile`). A PostgreSQL connection to CockroachDB (`crdb_version`) takes CockroachDB's profile; its SQL rules are the `postgres` dialect's. A PostgreSQL connection to Amazon Redshift (`server_version` 8), or a Redshift connection to anything else, is refused with `CONNECTION_REFUSED` and a hint naming the engine to choose, and so is a PostgreSQL connection whose startup packet Redshift refuses. Detection never loosens the gate.
- **Amazon Redshift is a preview, not checked against a live cluster** (WP 5.6, `src/profiles/redshift/`) until PR 7 runs `test/fixtures/redshift/CHECKLIST.md` against one. It is tested on catalog fixtures written from the AWS documentation (`test/fixtures/redshift/`). It sends no settings in the startup packet, only `set_config` with bound values once connected; catalog rows come back as plain text from pg_catalog or SVV views, joined in TypeScript; a fixed type table reads SUPER as JSON and VARBYTE as bytes; strings double their quotes and backslashes and never use `E'…'`, so they end in the same place whichever way Redshift reads a backslash; TLS is `verify-full` for `redshift://` URLs; there are no savepoints, `RETURNING`, indexes or analysed plans, and read-only is the safety gate's alone.
- **Transaction state** comes from each ReadyForQuery (`I`, `T`, `E`).
- **Cancel.** `descriptor.cancel` runs `pg_cancel_backend(<pid>)` on an auxiliary session; aborting `execute`'s signal sends a protocol CancelRequest. A cancel gives `CANCELLED`, `statement_timeout` gives `TIMEOUT`.
- **Errors** map to SuiteError codes (`AUTH_FAILED`, `DATABASE_NOT_FOUND`, `READ_ONLY_VIOLATION`, `CONNECTION_*`, `TLS_ERROR`, …); everything else is `QUERY_ERROR` with `engineCode`, `detail`, `hint` and `position`. The position is a 0-based UTF-16 offset with a 1-based line and column; the server counts characters, so emoji earlier in the statement are handled.
- **Introspection** uses set-based `pg_catalog` queries, never `information_schema`: databases, schemas, every object kind (tables, partitions, views, materialized views, foreign tables, sequences, functions and procedures with signatures, triggers, enums, domains, composite types, indexes), `table()`, `ddl()`, completion data capped at 5 MB, user types and row estimates. Against 10,000 tables, `objects()` takes about 0.2 s, `completion()` about 0.5 s and `table()` about 15 ms. Each catalog query is reported to `opts.onStatement` for the console log (SQL-12), as written, without the `json_agg` wrapper it is sent in.
- **Plans** (WP 5.9, features `explainPlan` and `explainAnalyze`). `explainPlan` sends `EXPLAIN (FORMAT JSON, VERBOSE[, ANALYZE, BUFFERS])` through `execute`, so the server refuses a second statement (Parse), and reports it to `opts.onStatement`. `normalizePg` turns the JSON into `ExplainPlan`: node ids in pre-order, `Parallel` named in the type, relations with their schema (from VERBOSE), the first condition as `detail`, actual time over all loops, shared buffers, `spilled` from a sort's space type or a hash's batches, `fullScan` for a Seq Scan, and the node's other scalar properties in `extra` (never `Output`). The server's text stays in `raw`; the core cuts the tree to the contract's limits and adds the highlights.
- **Dialect.** Deterministic SQL: every identifier quoted, literals escaped for the session's `standard_conforming_strings`, filters with `ILIKE … ESCAPE`, `INSERT/UPDATE … RETURNING *`, and DDL for every structure operation (`USING` casts for type changes, `CREATE INDEX CONCURRENTLY` and database statements marked `transactional: false`, routine drops with signatures).

## TLS modes

| Mode          | Behaviour                                                             |
| ------------- | --------------------------------------------------------------------- |
| `disable`     | No TLS                                                                |
| `prefer`      | TLS first; plain only when the server says it doesn't support TLS     |
| `require`     | TLS without certificate checks                                        |
| `verify-ca`   | The certificate chain is checked against the CA; the host name is not |
| `verify-full` | The CA and the host name (or `ssl.servername`, for tunnels)           |

Client certificates (`ssl.cert`, `ssl.key`) work in every TLS mode.

## Known limits

- `bytea` values carry a 64-byte preview (`{ $t: 'binary' }`); the driver API has no way to hand the full bytes to the result store, so `literal()` refuses a preview rather than write it back truncated.
- A trigger's `ObjectRef` carries its table's name in `signature`, because DROP and RENAME TRIGGER need the table.
- `dropObject` on a domain writes `DROP TYPE`, which Postgres refuses for domains; a ref cannot tell the two apart.
- The dialect reads `standard_conforming_strings` from an extra `standardStrings` field on the session's `server`. Without it, strings that contain backslashes are written as `E''` literals, which read the same under either setting.
- RowDescription reports a domain's base type, so result columns show the base type's name.

## Tests

- `pnpm vitest run packages/driver-postgres`: unit tests (no Docker).
- `pnpm test:integration packages/driver-postgres`: connect, TLS, execute, cancel, introspection and the shared conformance suite on `pg14` and `pg18` (`pnpm test:env:up` first).
- `SUITE_CAPTURE_EXPLAIN=1 pnpm test:integration packages/driver-postgres/test/explain.integration.test.ts`: rewrites the raw plans in `test/explain/raw/` from the servers (see its README).
- `SUITE_BENCH=1 pnpm test:integration packages/driver-postgres/test/large-schema.integration.test.ts`: the 10,000-table benchmark.
