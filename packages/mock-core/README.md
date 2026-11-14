# @suite/mock-core

An in-memory core that implements every method and event of the RPC API (spec 02 §5) and runs in a browser. The app uses it in mock mode (`?scenario=`, spec 03 §13), and component tests use it through `@suite/mock-core/testing`. Imports only `@suite/contracts`, `@suite/rpc` and `@suite/sql-tools`, and no Node built-ins.

## Public API

| Export                                                                          | What it does                                                                                                                                                                                                                |
| ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `createMockCore({ scenario?, storage?, now?, validateResults? })`               | Returns `{ scenario, state, connect(transport), createClient(options?), close() }`. Pass `window.localStorage` as `storage` in a browser so a reload keeps history, saved queries, workspace, drafts, uiState and settings. |
| `SCENARIO_NAMES`, `scenarioFromSearch(location.search)`, `ScenarioName`         | `default`, `empty`, `huge`, `slow`, `errors`                                                                                                                                                                                |
| `CONNECTION_IDS`, `GROUP_IDS`                                                   | Ids of the fixture connections and groups                                                                                                                                                                                   |
| `StorageLike`                                                                   | The part of Web Storage the mock uses                                                                                                                                                                                       |
| `@suite/mock-core/testing`: `createMockCoreClient({ scenario?, windowId?, … })` | A typed `CoreClient` on a fresh mock, with results validated against the catalog                                                                                                                                            |

## Fixtures

| Connection     | Engine   | Environment | Notes                                                                                      |
| -------------- | -------- | ----------- | ------------------------------------------------------------------------------------------ |
| `prod-eu`      | Postgres | production  | 2 SSH hops. The first open asks about the first hop's host key. Safe mode `confirmWrites`. |
| `staging-shop` | MySQL    | staging     | Databases `shop` and `shop_archive`                                                        |
| `dev-maria`    | MariaDB  | development | Password policy `ask`: opening prompts for it                                              |
| `local.sqlite` | SQLite   | local       |                                                                                            |

Every connection serves the `shop` schema (`src/fixtures/shop.ts`): 29 tables covering every `CellKind`, foreign keys, views, a materialized view (Postgres), functions and a procedure, a trigger on `orders`, a sequence, enum types, `event_log` with no key, a 300 KB value (`products` row 1, shown as `large`) and 2 KB binaries. Rows are generated deterministically on first use, then edited in place.

## Scenarios

| Name                  | What changes                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `default`             | Everything above                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `empty`               | No connections, groups, history or saved queries: a fresh install                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `huge`                | `prod-eu` gains a `bulk` schema with 10,000 tables and `public.big_events`, 1,000,000 × 20 rows generated from their index                                                                                                                                                                                                                                                                                                                                                          |
| `slow`                | Every method answers after 200–2,000 ms                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `errors`              | `prod-eu`, `staging-shop` and `dev-maria` fail to open (SSH auth, refused, bad password); queries and table pages on `local.sqlite` fail with `permission denied`                                                                                                                                                                                                                                                                                                                   |
| `bigPlan`             | Every `explain.plan` and `explain.running` plan has 5,000 nodes, four children to a node and seven levels deep                                                                                                                                                                                                                                                                                                                                                                      |
| `erDiagram`           | prod-eu's `shop` gains schema `app` (300 tables with composite, self-referencing, one-to-one, nullable, cyclic and cross-schema keys, and a hostile table name), `audit` and an empty `scratch` (WP 5.8)                                                                                                                                                                                                                                                                            |
| `monitor`             | Projects, plus web-1, db-1 and staging-1 watched as the monitor applet's design boards show them: web-1 needs a reboot for kernel 6.8.0-49 and has 4 security updates; staging-1's shop-queue is down; db-1 is healthy. Health with a gap, services, log sources (MySQL and auth.log unreadable without `adm`), error groups, updates, the kernel and alerts; samples while a window focuses a server, lines while it follows its logs, and a background cycle every 15 s (WP 16.6) |
| `monitor-empty`       | The same Servers saved, none watched                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `monitor-first-check` | web-1 just watched: `checking`, its first check done 3 s after start                                                                                                                                                                                                                                                                                                                                                                                                                |
| `monitor-sign-in`     | `monitor`, with web-1 waiting for the user to sign in (`needsSignIn`, `SSH_AUTH_FAILED`): a check never prompts                                                                                                                                                                                                                                                                                                                                                                     |

## Queries

`query.run` splits with `@suite/sql-tools`, applies the safety gate (tokens are single-use, bound to the statements and valid for 5 minutes), returns `started`, then emits `statementStarted` → `resultOpened` → `resultProgress` (≤ 10 per second) → `statementFinished` for each statement and `runFinished` at the end. Every statement goes to `console.entry` and history.

- `SELECT * | columns | count(*) FROM <table> [LIMIT n [OFFSET m]]` serves fixture rows. `WHERE`, `JOIN` and `ORDER BY` are ignored; use the table browser for filters.
- `SELECT 1, 'x' AS y` returns its literals. `pg_sleep(n)` and `SLEEP(n)` wait (cancellable).
- `BEGIN`/`COMMIT`/`ROLLBACK` change the session's transaction state; DDL emits `schema.invalidated`; writes report rows affected but change nothing (use edits or structure changes).
- Magic comments before a statement: `-- mock:rows=N`, `-- mock:delay=MS`, `-- mock:error=CODE`, `-- mock:notice=TEXT`.
- Error positions are mapped to the editor: `offset` adds `sqlOffset`; `line` and `column` count within the submitted SQL.

## Other behaviour worth knowing

- Methods that need a connection fail with `NOT_FOUND` until `connections.open`.
- Files (`exportFile`, `importFile`, `saveCell`, transfer outputs) live in an in-memory file system, so `importFile` reads only what the mock exported.
- Transfer jobs report progress four times a second for two seconds, then finish.
- `explain.plan` serves a three-level plan over the table the statement names, with one highlight of each kind under ANALYZE (only the large full scan without it). A plan-only explain is gated as `EXPLAIN <statement>`, a read, so it asks only at `confirmAll`; ANALYZE is gated as the statement, and always asks on a protected connection. `explain.export` writes into the in-memory file system.
- `schema.tables` answers the scope's tables in `schema.objects` order, capped by `capSchemaTables` as the core caps them (WP 5.8). `diagram.export` writes into the in-memory file system.
- `chart.data` checks, refuses and reads cells with the core's rules (`@suite/sql-tools`'s charts module), in windows of 5,000 rows with a yield between them. A category axis behaves as the core's; a continuous axis groups exact x values and thins with `every` only, where the core keeps each x range's lowest and highest point (WP 5.15). `chart.export` writes into the in-memory file system. `savedQueries.save` without `meta` keeps the stored one, as the core does.
- Raw SQL filters (`operator: 'raw'`) aren't evaluated: `UNSUPPORTED`.

## Adding to a handler

Each namespace has one file in `src/handlers/` (a later applet's in `src/applets/<id>/handlers/`, registering only `<id>.*` methods) that default-exports `defineMockHandlers({ … })`; `drafts.*` and `uiState.*` live in `workspace.ts`, and `console.ts` holds no methods. Files are found with `import.meta.glob`; registering a method twice throws. Handlers get `{ mock, signal, origin, emit }`; shared state and helpers are in `src/runtime/`.

## Tests

`pnpm vitest run packages/mock-core`
