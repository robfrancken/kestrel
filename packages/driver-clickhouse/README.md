# @suite/driver-clickhouse

The ClickHouse driver (WP 5.5): ClickHouse 25.3 or later, self-hosted or ClickHouse Cloud, over its HTTP interface with [`@clickhouse/client-web`](https://www.npmjs.com/package/@clickhouse/client-web) (Apache-2.0, pure JavaScript, no dependencies, pinned to 1.24.0), the official client's `fetch` flavour. Every request goes through `ConnectParams.fetch`, the core's egress gate, `KILL QUERY` and catalog queries included; the driver refuses to connect without it and never uses the global `fetch`.

```ts
import { clickhouseDescriptor, clickhouseInfo } from '@suite/driver-clickhouse';
```

The core registers it from `packages/core/src/drivers/clickhouse.ts`. In the desktop build, `@clickhouse/client-web` is a lazy dependency (`apps/desktop/electron.vite.config.ts`): it loads with the first ClickHouse connection, never at startup.

## Connection fields

| Field    | Meaning                                                                                                                                                                                                                                                                                                                                                                                                      |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Host     | A host name or IP address only: anything with a scheme, a path, a user name, `?`, `#` or `%` is refused.                                                                                                                                                                                                                                                                                                     |
| Port     | Empty: 8443 for HTTPS, or 8123 for plain HTTP to this computer. Through an SSH tunnel, enter the server's HTTP port (8123): with the port empty the tunnel goes to 8443, the server's HTTPS port, and plain HTTP sent there fails.                                                                                                                                                                           |
| User     | `default` when empty.                                                                                                                                                                                                                                                                                                                                                                                        |
| Password | The `dbPassword` secret. It is sent only in the `Authorization: Basic` header, built from the UTF-8 bytes of `user:password` (any character works), never in a URL, and is replaced with `[password]` in any error message. The client library never gets it, and its console logging is off.                                                                                                                |
| Database | The current database, `default` when empty.                                                                                                                                                                                                                                                                                                                                                                  |
| Settings | Advanced: ClickHouse settings sent with every request, one `name=value` per line (`#` lines are comments), at most 100 lines and 64 KB. The settings the driver sets itself (the output format and value settings, `readonly`, `max_execution_time`, the HTTP interface's own parameters such as `database`, `user`, `password` and `param_*`, and `format_display_secrets_in_show_and_select`) are refused. |

`clickhouse://[user[:password]@]host[:port][/database][?secure=false&name=value…]` URLs (and `ch://`) fill the form: the password goes into the draft's secrets only, `secure=false` gives TLS mode `disable`, and every other key that is a setting's name becomes a line of Settings. Keys the driver owns are dropped, each with a warning that names the key, never its value. `https://` URLs aren't claimed.

## TLS modes

HTTPS is always verified against the certificate authorities Node ships, whatever the mode. CA and client-certificate files aren't supported yet, and HTTPS can't go through an SSH tunnel (the certificate names the server, not the tunnel's end).

| TLS mode                                        | Host                                                                               | Sent as                                                                                                             |
| ----------------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `disable`                                       | this computer (`localhost`, 127.0.0.0/8, `::1`), directly or through an SSH tunnel | plain HTTP                                                                                                          |
| `disable`                                       | any other                                                                          | refused: plain HTTP never leaves this computer except inside an SSH tunnel                                          |
| `prefer`                                        | this computer, connected directly                                                  | plain HTTP: a local server listens on 8123 without TLS                                                              |
| `prefer`, `require`, `verify-ca`, `verify-full` | through an SSH tunnel                                                              | refused, with the hint to use `disable` inside the tunnel: `prefer` never falls back to plain HTTP from the bastion |
| `prefer`, `require`, `verify-ca`, `verify-full` | any other                                                                          | HTTPS, verified                                                                                                     |

**ClickHouse Cloud** services take HTTPS on 8443 with a public certificate: enter the service's host with the port empty and any TLS mode but `disable`. An idle service wakes on the first request, which can take longer than the connect timeout; try again. **Through an SSH tunnel**, use TLS mode `disable` and enter the server's HTTP port, 8123.

## Sessions

ClickHouse's HTTP interface keeps no state between requests, and ClickHouse Cloud keeps a `session_id` on one replica only with replica-aware routing. So the driver keeps a session's state itself and sends it with every request: the current database (`USE`), the settings (`SET`), the role (`SET ROLE`) and read-only. It survives a load balancer and a reconnect. Temporary tables need a server session, so `CREATE TEMPORARY TABLE` is refused with a hint to use a regular table, a subquery or `WITH`. There are no transactions: `BEGIN`, `COMMIT` and `ROLLBACK` are refused.

A user whose profile sets `readonly = 1` is refused at connect: it can change no setting, so the driver can't ask for exact values. Use a user with `readonly = 2`, which is read-only too; its sessions are read-only.

## Results and values

Every statement asks for `JSONCompactEachRowWithProgress`, which streams rows with live progress; rows reach the core in batches, and the server waits while the core does (backpressure). One statement per request.

- `Int64` to `Int256` and `UInt64` to `UInt256` are numbers inside ±(2^53 − 1) and exact `bigint` values beyond. Decimals are exact decimal text. `Float32` and `Float64` are numbers, with `inf`, `-inf` and `nan` as text.
- `DateTime` and `DateTime64` are shown in the column's own time zone, else the session's `session_timezone`, else the server's, with the offset at that instant; the fraction is copied as sent. `Date` and `Date32` are dates, `Time` and `Time64` times.
- `Array` is an array of values, each converted as its own type. `Tuple`, `Map`, `Nested`, `JSON` and the geo types are JSON, with 64-bit values kept as strings inside. `LowCardinality` is unwrapped, `Nullable` is null or the value.
- **String bytes that aren't UTF-8 show replacement characters (U+FFFD).** Binary `FixedString` values, such as `MD5(…)`'s, are the usual case: read them with `hex(col)` or `base64Encode(col)`.
- A statement whose own `SETTINGS`, at any depth, name a setting that changes how values are sent (`output_format_json_quote_*`, `output_format_json_named_tuples_as_objects`, `date_time_output_format`) is refused before it is sent, with a hint, instead of showing a wrong value, and so is one naming `format_display_secrets_in_show_and_select`; so is a `FORMAT` clause, when the answer comes back in it: Export writes other formats. Other settings in a query's `SETTINGS` (`max_execution_time = 0`, say) aren't checked.
- Parameters become ClickHouse's typed substitutions `{p1:Type}`, their values sent as URL parameters. ClickHouse's own `{name:Type}` substitutions in the SQL aren't the editor's parameters: the server fails with "Substitution `name` is not set".

## Cancel, the statement timeout and progress

Cancel aborts the request and sends `KILL QUERY` with the statement's query id. Every read, in every session, carries `readonly = 2`, so the server stops it as soon as its request closes, even when `KILL QUERY` reaches another replica of a load-balanced service. A write stops through `KILL QUERY` alone, and keeps what it already wrote; on another replica it keeps running. The statement timeout does the same and also sends `max_execution_time`. Progress (rows and bytes read, of the total when the server knows it) goes to the core at most four times a second, and a statement that read rows for more than a second ends with a "Read … rows" notice.

When a profile's settings constraints forbid changing `readonly`, reads run without it, which the first statement's notices say: an aborted read then runs on until it ends or `KILL QUERY` reaches it.

## Read-only

A read-only session sends `readonly = 2` with every request, which the server enforces. Before sending, the driver also refuses anything that isn't a read or a session setting, `SET readonly = 0`, and any call of a table function that reaches outside the server: those in sql-tools' list and those the server itself marks `allow_readonly = 0`, loaded at connect. `SET readonly = n` is handled by the driver and never sent. A table that already reaches outside (a `URL` or `S3` engine, a view over `url()`, an HTTP dictionary) still reads outside when selected.

## SQL, structure and the catalog

- **The dialect** quotes names with backticks and always writes a table's database. Literals: text with backslash escapes, bigints and decimals quoted (ClickHouse converts a string to the column's type), timestamps through `parseDateTime64BestEffort` at the value's own scale (so a value up to 2299 fits), bytes through `unhex`. Text filters compare `toString(col)` with `ILIKE`. A page without a sort reads with `max_threads = 1`, so pages follow one storage order, though a merge between two pages can still move rows. EXPLAIN is `EXPLAIN indexes = 1`, shown as text.
- **No row edits** (`rowEdits: false`): ClickHouse runs updates and deletes later, as mutations, so the grid can't show what an edit did. The dialect writes plain `INSERT`s only, and refuses updates and deletes. Change rows with `ALTER TABLE … UPDATE` or `DELETE` in a query.
- **No transactions** (`transactions: false`): each statement takes effect on its own.
- **Structure changes** are limited to adding, dropping and renaming columns, column and table comments, creating a table (MergeTree, sorted by its primary key, or by `tuple()` without one), creating a database, and dropping, renaming and truncating objects, each with its warning. A column's type is one type expression: nothing of a column clause (`DEFAULT`, `CODEC`, `TTL`…) can follow it. An existing column's type, nullability and default change with a mutation that rewrites the table: run `ALTER TABLE … MODIFY COLUMN` in a query. Indexes, foreign keys, unique constraints and primary-key changes are refused.
- **Introspection** reads `system.tables`, `system.columns` and `system.data_skipping_indices`, three statements for a table or a whole database, with every name as a `{name:String}` parameter. The primary key is reported, and the Info tab says it isn't unique; data-skipping indexes are the indexes; `CONSTRAINT … CHECK` comes from the table's CREATE statement. There are no foreign keys, unique constraints or triggers. Temporary tables aren't listed. SQL user-defined functions belong to the server and are listed under every database.
- **DDL** is `SHOW CREATE`, which keeps ClickHouse's own masking of secrets in engine arguments (`[HIDDEN]`): the driver never sends `format_display_secrets_in_show_and_select` and refuses it in settings, in `SET` and in a query's own `SETTINGS`. The database before the created object's name is left out, so the statement runs in any database.
- A catalog answer is capped at 64 MiB.

## Not supported

Transactions, row edits, the structure changes above, backups, the activity view, the visual plan, CA and client-certificate files, HTTPS through SSH tunnels, temporary tables (no server session), users with `readonly = 1`, and servers older than 25.3. `RowBinary`, which would keep string bytes that aren't UTF-8, is later work.

## Tests

- `pnpm test:unit packages/driver-clickhouse`: unit tests against a fake ClickHouse HTTP interface (`test/support/fake-clickhouse.ts`), a `fetch` function that records every request and answers from a script.
- `pnpm test:integration packages/driver-clickhouse`: the shared conformance suite (`clickhouse.conformance.test.ts`) and the `*.integration.test.ts` files against the test environment's ClickHouse 26.8 (`pnpm test:env:up` first). The run skips `rowChanges` and `transactions`, and declares `structure.addForeignKey`, `structure.addIndex`, `introspection.foreignKeys` and `introspection.uniques`: ClickHouse has none of them.
