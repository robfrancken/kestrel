# @suite/driver-libsql

The libSQL / Turso driver (WP 5.7): Turso databases and self-hosted libSQL servers (`sqld`, `turso dev`), over Hrana over HTTP with [`@libsql/hrana-client`](https://www.npmjs.com/package/@libsql/hrana-client) (MIT, pure JavaScript, pinned to 0.10.0). Every request goes through `ConnectParams.fetch`, the core's egress gate; the driver refuses to connect without it. The SQL, introspection and plans are SQLite's, through `@suite/driver-sqlite/family`.

```ts
import { libsqlDescriptor, libsqlInfo } from '@suite/driver-libsql';
```

## Connection fields

| Field      | Meaning                                                                                                                                                                                                                                                                                                                                                            |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Host       | A Turso database's host (`mydb-myorg.turso.io`) or a libSQL server's. A host name or IP address only: anything with a path, a user name, `?`, `#` or `%` is refused.                                                                                                                                                                                               |
| Port       | 443 by default.                                                                                                                                                                                                                                                                                                                                                    |
| Auth token | The `dbPassword` secret. It is sent only as `Authorization: Bearer …`, never in a URL, and is replaced with `[token]` in any error message. Turso: `turso db tokens create` (add `--read-only` for a token that can't write).                                                                                                                                      |
| Namespace  | The `database` field: a self-hosted server's database, sent as the `x-namespace` header. Empty for Turso.                                                                                                                                                                                                                                                          |
| TLS mode   | `disable` is plain HTTP, allowed only to this computer (`localhost`, 127.0.0.0/8, `::1`) or inside an SSH tunnel. Every other mode is HTTPS, with the certificate checked against the authorities Node ships. CA and client-certificate files aren't supported, and HTTPS can't go through an SSH tunnel (the certificate names the server, not the tunnel's end). |

`libsql://host[:port][?tls=0][&authToken=…]` URLs fill the form: `?tls=0` means plain HTTP and needs a port; the token goes into the draft's secrets only.

## What differs from SQLite

- **Sessions are Hrana streams**: server-side SQLite connections that keep their state while requests keep coming. A libSQL server drops a stream 10 s after its last request. While a transaction is open, the session keeps its stream alive (a request every 4 s); outside one, a session idle for 8 s reports itself dead, and the core reconnects it on next use and runs the startup SQL again. Temporary tables and session settings therefore last while a session is in use.
- **Results arrive whole** and are handed on in batches. A libSQL server returns at most 10 MB per statement unless configured otherwise (`SQLD_MAX_RESPONSE_SIZE`); a larger result fails with a hint to add a LIMIT or browse the table, which pages. The driver takes at most 64 MB in one answer.
- **Cancel and the statement timeout** abort the request in flight. Hrana has no cancel, so the server may still finish the statement, and a transaction the statement was in ends when the server drops the session. The next statement runs on a new stream.
- **Only the base URL's origin.** A Hrana answer may name a `base_url` for the stream's next requests; one on any other origin, this computer included, is refused before anything is sent.
- **Read-only sessions** refuse every statement that isn't a read or transaction control before sending it (libSQL servers refuse `PRAGMA query_only = …`). A read-only token is the server's own layer.
- **Table rebuilds** run without `PRAGMA legacy_alter_table`, which libSQL servers refuse. A view, or a trigger on another table, that names the table makes the server stop the rebuild; ROLLBACK leaves the table as it was.
- **Query results aren't editable**: Hrana reports a column's name and declared type, not its table. Table pages are.
- **Vectors**: `F32_BLOB(n)` and libSQL's other vector types are in the type picker; their values show as binary with their declared type (`SELECT vector_extract(col)` reads one as text).
- **Introspection** sends one request per catalog query.
- **No backup**: there is no file to copy.
- **Local libSQL files** open with the SQLite driver.

## Tests

- `pnpm test:unit packages/driver-libsql`: unit tests against a fake libSQL server (`test/support/fake-sqld.ts`), a `fetch` function that speaks Hrana 2 over a SQLite file per namespace. It copies what `sqld` does that matters here: batons, idle expiry, the token, namespaces, the 10 MB cap, its refusal of most pragmas with a value and of ATTACH.
- `pnpm test:integration packages/driver-libsql`: the shared conformance suite against the fake, no Docker.
