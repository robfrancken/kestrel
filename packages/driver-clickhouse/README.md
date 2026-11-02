# @suite/driver-clickhouse

The ClickHouse driver (WP 5.5): ClickHouse 25.3 or later, self-hosted or ClickHouse Cloud, over its HTTP interface with [`@clickhouse/client-web`](https://www.npmjs.com/package/@clickhouse/client-web) (Apache-2.0, pure JavaScript, no dependencies, pinned to 1.24.0), the official client's `fetch` flavour. Every request goes through `ConnectParams.fetch`, the core's egress gate, `KILL QUERY` and catalog queries included; the driver refuses to connect without it and never uses the global `fetch`.

```ts
import {
  cancelClickhouse,
  clickhouseInfo,
  connectClickhouse,
  parseClickhouseUrl,
} from '@suite/driver-clickhouse';
```

The dialect, the introspection and the descriptor come in WP 5.5 PR 4; nothing imports the package until PR 7 registers it.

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

## Sessions

ClickHouse's HTTP interface keeps no state between requests, and ClickHouse Cloud keeps a `session_id` on one replica only with replica-aware routing. So the driver keeps a session's state itself and sends it with every request: the current database (`USE`), the settings (`SET`), the role (`SET ROLE`) and read-only. It survives a load balancer and a reconnect. Temporary tables need a server session, so `CREATE TEMPORARY TABLE` is refused with a hint to use a regular table, a subquery or `WITH`. There are no transactions: `BEGIN`, `COMMIT` and `ROLLBACK` are refused.

A user whose profile sets `readonly = 1` is refused at connect: it can change no setting, so the driver can't ask for exact values. Use a user with `readonly = 2`, which is read-only too; its sessions are read-only.

## Results and values

Every statement asks for `JSONCompactEachRowWithProgress`, which streams rows with live progress; rows reach the core in batches, and the server waits while the core does (backpressure). One statement per request.

- `Int64` to `Int256` and `UInt64` to `UInt256` are numbers inside ±(2^53 − 1) and exact `bigint` values beyond. Decimals are exact decimal text. `Float32` and `Float64` are numbers, with `inf`, `-inf` and `nan` as text.
- `DateTime` and `DateTime64` are shown in the column's own time zone, else the session's `session_timezone`, else the server's, with the offset at that instant; the fraction is copied as sent. `Date` and `Date32` are dates, `Time` and `Time64` times.
- `Array` is an array of values, each converted as its own type. `Tuple`, `Map`, `Nested`, `JSON` and the geo types are JSON, with 64-bit values kept as strings inside. `LowCardinality` is unwrapped, `Nullable` is null or the value.
- **String bytes that aren't UTF-8 show replacement characters (U+FFFD).** Binary `FixedString` values, such as `MD5(…)`'s, are the usual case: read them with `hex(col)` or `base64Encode(col)`.
- A query whose own `SETTINGS` change how values are sent (`output_format_json_quote_decimals = 0`, `date_time_output_format = 'simple'`) fails with a hint instead of showing a wrong value, and so does a `FORMAT` clause: Export writes other formats.
- Parameters become ClickHouse's typed substitutions `{p1:Type}`, their values sent as URL parameters. ClickHouse's own `{name:Type}` substitutions in the SQL aren't the editor's parameters: the server fails with "Substitution `name` is not set".

## Cancel, the statement timeout and progress

Cancel aborts the request and sends `KILL QUERY` with the statement's query id. Every read, in every session, carries `readonly = 2`, so the server stops it as soon as its request closes, even when `KILL QUERY` reaches another replica of a load-balanced service. A write stops through `KILL QUERY` alone, and keeps what it already wrote; on another replica it keeps running. The statement timeout does the same and also sends `max_execution_time`. Progress (rows and bytes read, of the total when the server knows it) goes to the core at most four times a second, and a statement that read rows for more than a second ends with a "Read … rows" notice.

When a profile's settings constraints forbid changing `readonly`, reads run without it, which the first statement's notices say: an aborted read then runs on until it ends or `KILL QUERY` reaches it.

## Read-only

A read-only session sends `readonly = 2` with every request, which the server enforces. Before sending, the driver also refuses anything that isn't a read or a session setting, `SET readonly = 0`, and any call of a table function that reaches outside the server: those in sql-tools' list and those the server itself marks `allow_readonly = 0`, loaded at connect. `SET readonly = n` is handled by the driver and never sent. A table that already reaches outside (a `URL` or `S3` engine, a view over `url()`, an HTTP dictionary) still reads outside when selected.

## Tests

- `pnpm test:unit packages/driver-clickhouse`: unit tests against a fake ClickHouse HTTP interface (`test/support/fake-clickhouse.ts`), a `fetch` function that records every request and answers from a script.
- `pnpm test:integration packages/driver-clickhouse`: the `*.integration.test.ts` files against the test environment's ClickHouse 26.8 (`pnpm test:env:up` first).
