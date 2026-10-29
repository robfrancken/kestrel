# External driver protocol 1.0

An external driver is a program, written in any language, that serves one or more database engines to {brand}. {brand} finds it in its data folder, starts it when a connection needs it, and talks to it over its stdin and stdout. To the rest of {brand} each engine it serves is an ordinary driver, and nothing the driver says is trusted.

This document is normative. MUST, MUST NOT, SHOULD and MAY are as in RFC 2119. The schemas in `@suite/driver-api/protocol` (`packages/driver-api/src/protocol`) are the machine-readable form of this document; where they disagree, file an issue. `packages/driver-api/test/protocol/examples/` holds one example of every message and a manifest.

## 1. Overview

- The **host** is {brand}'s core. The **driver** is the program.
- The host runs one driver process per installed driver. Every engine the driver serves, and every session on each, shares that process.
- Messages are JSON-RPC 2.0, one per line (NDJSON), over the driver's stdin (host to driver) and stdout (driver to host). stderr is a log.
- The host sends requests and notifications. The driver sends responses and notifications, **never requests**.
- The manifest (§3) describes everything {brand} lists before the driver runs: each engine's connection form, capabilities and dialect profile. Listing a driver never runs it.

## 2. Transport and framing

- Each message is one line of UTF-8 JSON ending in `\n`. A `\r` before the `\n` is allowed. Blank lines are ignored.
- A line MUST NOT be longer than 16 MiB (16,777,216 bytes, without its newline).
- JSON-RPC batches (arrays) are not used.
- A `__proto__` key anywhere in a message is dropped when it is read.
- The host's limits on what it reads are in §9. Breaking one, or sending a line that isn't valid UTF-8, isn't JSON or isn't a message, is a **protocol violation** (§8).

### 2.1 Lifetime

1. The host starts the binary named in the manifest with the manifest's `args`, no shell, the driver's folder as its working directory, and the environment of §10.2.
2. The host sends `initialize` (§5.1). The driver MUST answer within 10 s.
3. The host sends the `initialized` notification. From here both sides send only the negotiated version's messages.
4. To stop the driver, the host sends `shutdown`, waits up to 2 s for its answer, then sends the `exit` notification and closes stdin. After 2 s more it kills the process tree.
5. **The driver MUST exit within 2 s of its stdin ending,** whatever it is doing. This is how a driver outlives no host, even one that was killed.

The host also stops a driver after 5 minutes with no session and no call in flight, and starts it again on the next call that needs it.

## 3. The manifest

A driver is installed as a folder `<data folder>/drivers/<id>/<version>/` holding `suite-driver.json` and the binaries it names. The folder's name MUST be the manifest's `id` and `version`.

| Field         | Rule                                                                                                                          |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `manifest`    | `1`                                                                                                                           |
| `id`          | `^[a-z][a-z0-9-]{1,31}$`, not a reserved engine id (§3.2)                                                                     |
| `name`        | 1–64 characters                                                                                                               |
| `version`     | semver, at most 64 characters                                                                                                 |
| `protocol`    | the newest protocol version the driver speaks, `<major>.<minor>`. {brand} lists a driver of another major unavailable         |
| `license`     | an SPDX expression, at most 64 characters                                                                                     |
| `repository`  | an `https:` URL, at most 256 characters                                                                                       |
| `description` | optional, at most 500 characters                                                                                              |
| `binaries`    | at least one of `darwin-arm64`, `darwin-x64`, `linux-x64`, `linux-arm64`, `win32-x64`, `win32-arm64`, each `{ path, sha256 }` |
| `args`        | optional, at most 16 strings of at most 256 characters, passed as they are                                                    |
| `engines`     | 1–8 of `{ info, profile }`, each engine id once                                                                               |

- **`binaries[].path`** is relative to the driver's folder, with `/` separators, no `.` or `..` segment, no leading `/`, no `\` or `:`, at most 256 characters. After resolving links it MUST stay inside the folder, and it MUST be a regular file, not a link. On POSIX it MUST be executable; on Windows its name ends in `.exe`.
- **`binaries[].sha256`** is the binary's SHA-256 in 64 lower-case hex digits. The host checks it before every start.
- **Ownership (POSIX):** the `<id>` folder, the `<version>` folder and the binary MUST be owned by the user running {brand}, and none may be writable by group or others.

### 3.1 `info`

`info` is `DriverInfo` (`@suite/contracts`, `drivers.ts`) without `icon`, `external` and `unavailable`, which {brand} sets:

- `engine`: like `id`, not reserved, not served by a built-in driver or another external one.
- `displayName`: at most 64 characters. Field `label`s and choice labels: at most 120. `help`: at most 500. `placeholder` and string `defaultValue`s: at most 200.
- `fields`: at most 32, each key once. Keys are `host`, `port`, `socketPath`, `database`, `user`, `password`, `file` and `options.<name>` with `<name>` matching `^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$`. At most 100 `choices` per field.
- **Secrets:** only the `password` field may have `kind: 'password'`; {brand} stores it as the connection's database password, in the OS's secret store. An `options.<name>` whose name says it holds a secret (`token`, `apiKey`, `secret`, `password`…) is refused: options are stored in plain text and never redacted.
- `urlSchemes`: at most 4, each `^[a-z][a-z0-9+.-]{0,31}$`. `fileExtensions`: at most 8, each `^[a-z0-9]{1,16}$`. Neither may be one a built-in driver claims.
- `capabilities`: `backup` MUST be `null`, `security` MUST be absent, `identifierMaxLength` at most 1,024, `objectKinds` without duplicates, and `features` only from `explainPlan`, `explainAnalyze`, `processList`, `locks`, `serverStatus`, `serverVariables`, `principals`, `privileges`. Protocol 1.0 has no `killProcess` and no `securityDdl`.

### 3.2 Reserved engine ids

`postgres`, `mysql`, `mariadb`, `sqlite`, `sqlserver`, `duckdb`, `clickhouse`, `cockroachdb`, `redshift` and `libsql` (`RESERVED_ENGINE_IDS`). A driver whose `id`, or one of whose engines, takes one of these is not listed.

### 3.3 The dialect profile (`profile`)

{brand} builds the SQL it can build without the driver from the profile: quoted names, literals, the explain statement and the type list.

| Field               | Rule                                                                                                                                                                                                                        |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sqlToolsDialect`   | which of {brand}'s lexers reads this engine's SQL: `postgres`, `mysql`, `mariadb`, `sqlite`, `generic`, `duckdb`, `sqlserver`, `cockroachdb` or `redshift`. Pick the one whose lexing matches the engine's, else `generic`  |
| `formatterLanguage` | the SQL formatter's language, `^[a-z0-9]+$`, at most 32 characters                                                                                                                                                          |
| `identifier`        | `{ open, close }`: `"`/`"`, `` ` ``/`` ` `` or `[`/`]`. A quote inside a name is doubled                                                                                                                                    |
| `string`            | `{ backslashEscapes, nationalPrefix }`: whether `\` escapes in a string literal; `'N'` or null. A `'` inside a string is doubled, and so is `\` when `backslashEscapes` is set                                              |
| `booleans`          | `{ true: 'TRUE', false: 'FALSE' }`, `{ true: '1', false: '0' }` or `{ true: "'t'", false: "'f'" }`                                                                                                                          |
| `qualify`           | `{ database, schema }`: which parts a qualified name carries                                                                                                                                                                |
| `literals`          | per kind (`bigint`, `decimal`, `date`, `time`, `timestamp`, `timestampTz`, `interval`, `json`, `bytes`, `other`), how a value is written (§3.3.2). `timestampTz` writes a timestamp with a time zone, else `timestamp` does |
| `explainPrefix`     | the words before a statement that ask for its plan, or null (§3.3.1). Required when `capabilities.explain` is true                                                                                                          |
| `typeCatalog`       | at most 500 `DataTypeSpec`s, for the type picker                                                                                                                                                                            |
| `parameterStyle`    | optional: `dollarNumber` (`$1`) or `questionMark` (`?`), the placeholders `session.execute`'s `params` bind                                                                                                                 |

**The profile's quoting MUST agree with its lexer.** {brand} quotes with the profile, but its safety gate reads the SQL with the lexer `sqlToolsDialect` names. If they disagree, a value or a name could end its quote early in the lexer's reading, and SQL could be hidden from the gate. So the lexer MUST read the chosen `identifier` pair as a quoted name, and `string.backslashEscapes` MUST be what the lexer does:

| `sqlToolsDialect`                   | quoted names      | backslash escapes |
| ----------------------------------- | ----------------- | ----------------- |
| `postgres`, `duckdb`, `cockroachdb` | `"`               | no                |
| `redshift`                          | `"`               | yes               |
| `mysql`, `mariadb`                  | `` ` ``           | yes               |
| `sqlite`, `sqlserver`               | `"`, `` ` ``, `[` | no                |
| `generic`                           | `"`, `` ` ``      | no                |

#### 3.3.1 The explain prefix

{brand} runs `<explainPrefix> <statement>` after gating only the statement, so the prefix MUST ask for a plan and never run anything: it starts with the word `EXPLAIN` (any case), never contains `ANALYZE` or `ANALYSE`, is at most 64 characters, and uses only letters, `_`, spaces, `(`, `)`, `,` and `=`. `EXPLAIN (FORMAT JSON)` is fine; `EXPLAIN ANALYZE` isn't. A plan that runs the statement goes through `admin.explainPlan` with `analyze: true`, which {brand} gates as a run.

#### 3.3.2 Literal rules

- `{ form: 'string' }`: the value's text as a string literal.
- `{ form: 'number' }` (`bigint` and `decimal` only): the text bare, when it is a plain number.
- `{ form: 'typed', keyword }`: `<keyword> '<text>'`, e.g. `DATE '2026-10-29'`.
- `{ form: 'cast', type }`: `CAST('<text>' AS <type>)`.
- `{ form: 'hex', prefix, suffix }` (`bytes`, and `bytes` only so): `<prefix><hex digits><suffix>`, e.g. `X'cafe'` or `0xcafe`. Each is at most 4 characters of `X`, `'`, `"`, `0`, `x`, `\` and letters; together they close every quote they open, the suffix is at most one quote, and a `\` never ends the prefix or comes before a quote.

`keyword` and `type` match `^[A-Za-z][A-Za-z0-9_ ]{0,31}$`. A kind with no rule can't be written as a literal; {brand} then refuses the edit with `INVALID_INPUT`. `null` is `NULL`, a column default is `DEFAULT`, and numbers are written as JavaScript writes them.

## 4. Version negotiation

A protocol version is `<major>.<minor>`. A new minor only adds what a peer of an older minor can do without; a new major may change anything.

- The manifest's `protocol` is the newest version the driver speaks. {brand} lists a driver of another major unavailable (`protocol`) and never starts it.
- `initialize` carries the host's version. The driver MUST answer with the newest version it speaks that has the host's major and a minor **at or below** the host's. An answer with another major, or a newer minor, fails the handshake.
- After the handshake both sides send only that version's methods and notifications. Anything else is a violation (§8).

This document is version **1.0**.

## 5. Methods (host to driver)

A request's `id` is the host's; the driver echoes it. Results are checked against the contracts' schemas (`@suite/contracts`): `ServerInfo` here is `{ version (≤ 256 characters), versionNumber, flavor (≤ 64) }`.

### 5.1 Lifetime

| Method       | Params                                 | Result                                                                   |
| ------------ | -------------------------------------- | ------------------------------------------------------------------------ |
| `initialize` | `{ protocol: '1.0', maxMessageBytes }` | `{ protocol, driver: { name, version }, engines: { id, bulkTables }[] }` |
| `shutdown`   | `{}`                                   | `{}`                                                                     |

`engines` MUST be exactly the manifest's engine ids. `bulkTables` says whether the engine answers `introspect.tables`.

### 5.2 Sessions

| Method                                                                                       | Params                                                | Result                                                                                |
| -------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `session.open`                                                                               | `{ engine, params: WireConnectParams }`               | `{ sessionId, server: ServerInfo, backendId, capabilities, profile? }`                |
| `session.execute`                                                                            | `{ sessionId, executionId, sql, batchSize, params? }` | `{ result: ExecuteResult, transaction: 'idle' \| 'active' \| 'failed' \| 'unknown' }` |
| `session.cancel`                                                                             | `{ sessionId }`                                       | `{}`                                                                                  |
| `session.currentDatabase`, `session.currentSchema`                                           | `{ sessionId }`                                       | `{ name: string \| null }`                                                            |
| `session.useDatabase` (with `databaseSwitchInSession`), `session.setSchema` (with `schemas`) | `{ sessionId, name }`                                 | `{}`                                                                                  |
| `session.close`                                                                              | `{ sessionId }`                                       | `{}`                                                                                  |

- `sessionId` is the driver's: 1–64 characters of `[A-Za-z0-9_-]`. `executionId` is the host's (`x<n>`).
- `session.open` MUST connect before it answers. `capabilities` follow §3.1's rules and MUST NOT claim a feature the manifest's engine doesn't. `profile`, when sent, replaces the manifest's for that session and MUST keep its `sqlToolsDialect`.
- **`WireConnectParams`** is `ConnectParams` (`@suite/driver-api`) without `socketFactory` and `fetch`, plus `upstream: { host, port } | null`. When `upstream` is set, `host` and `port` are a relay's (§10.1): the driver MUST connect there, and use `upstream` only for TLS names (`ssl.servername` defaults to it), `Host` headers and messages. The password and TLS key arrive here and nowhere else.
- `session.execute` runs exactly one statement, binding `params` to its placeholders in `parameterStyle`. Rows stream as notifications (§7).

### 5.3 Introspection and administration

`introspect.<method>` for `databases`, `schemas`, `objects`, `table`, `tables`, `ddl`, `completion`, `types` and `estimateCount`, and `admin.<method>` for `explainPlan`, `processList`, `locks`, `serverStatus`, `serverVariables`, `principals`, `currentAccount` and `privileges`, take `{ sessionId, …the method's arguments by name }` and answer what the `Introspector` method, or the `DriverDescriptor` method of that name, returns (`@suite/driver-api`, spec 02 §7.4):

| Method                                                           | Arguments                               |
| ---------------------------------------------------------------- | --------------------------------------- |
| `introspect.databases`                                           | —                                       |
| `introspect.schemas`, `introspect.types`                         | `database`                              |
| `introspect.objects`                                             | `scope: { database, schema }`, `kinds?` |
| `introspect.table`, `introspect.ddl`, `introspect.estimateCount` | `ref`                                   |
| `introspect.tables`, `introspect.completion`                     | `scope`                                 |
| `admin.explainPlan`                                              | `sql`, `analyze`                        |
| `admin.serverVariables`                                          | `kind: 'variables' \| 'status'`         |
| `admin.privileges`                                               | `scope: { principal?, object? }`        |
| the other `admin.*`                                              | —                                       |

- `introspect.tables` exists only where `initialize` said `bulkTables`. Each `admin.*` method exists only with its feature (`currentAccount` with `principals`). The host never calls one that doesn't; a driver answers one it doesn't have with `-32601`.
- Each catalog statement a call sends MAY be reported as an `introspect.statement` notification (§6) before the call answers.

### 5.4 Builders

| Method               | Params                                                                                          | Result                                    |
| -------------------- | ----------------------------------------------------------------------------------------------- | ----------------------------------------- |
| `dialect.select`     | `{ engine, server: ServerInfo \| null, query: { ref, columns, filters, sort, limit, offset } }` | `{ sql }`                                 |
| `dialect.count`      | `{ engine, server, query: { ref, filters } }`                                                   | `{ sql }`                                 |
| `dialect.rowChanges` | `{ engine, server, input: { ref, structure, keyColumns, changes, returning } }`                 | `{ statements }`                          |
| `dialect.structure`  | `{ engine, server, op: StructureOperation, current: TableStructure \| null }`                   | `{ statements, warnings, transactional }` |

These are `Dialect`'s builders (spec 02 §7.5): deterministic, every identifier quoted, every literal escaped. **The host checks what they build** before its safety gate sees it: each string MUST be exactly one statement as `sqlToolsDialect` splits it; `select` and `count` MUST classify as reads and each `rowChanges` statement as a write; each statement is at most 1 MiB, `rowChanges` gives at most 4 × changes + 2 statements and `structure` at most 1,000. Anything else fails the call with `INTERNAL`. The gate then classifies every statement again, as for every driver. Nothing a driver reports (`command`, `returnedRows`, `rowsAffected`, an error code) decides what the gate allows.

## 6. Notifications

| From   | Notification           | Params                                             | Rules                                                                             |
| ------ | ---------------------- | -------------------------------------------------- | --------------------------------------------------------------------------------- |
| driver | `rows.columns`         | `{ executionId, columns: ColumnMeta[] }`           | at most once per execution, before any batch; at most 4,096 columns               |
| driver | `rows.batch`           | `{ executionId, rows: CellValue[][] }`             | needs a credit (§7); at most `batchSize` rows of exactly as many cells as columns |
| driver | `session.notice`       | `{ executionId, message }`                         | a server notice                                                                   |
| driver | `session.lost`         | `{ sessionId, message? }`                          | the database connection dropped                                                   |
| driver | `introspect.statement` | `{ requestId, statement: IntrospectionStatement }` | `requestId` is the pending `introspect.*` or `admin.*` request's id               |
| host   | `initialized`          | `{}`                                               | after the handshake                                                               |
| host   | `rows.credit`          | `{ executionId, batches: 1 }`                      | after each batch is consumed                                                      |
| host   | `exit`                 | `{}`                                               | after `shutdown`                                                                  |

**Cells** are `CellValue`s: `null`, booleans, finite numbers, strings, and tagged values with exactly their kind's keys (`{ "$t": "bigint", "v": "…" }`, `{ "$t": "timestamp", "v": "…", "tz": true }`…). Never `large`, which {brand} makes. `array` values nest at most 8 deep.

## 7. Streaming and cancellation

- **Credits.** An execution starts with 2 credits. Each `rows.batch` spends one; the host sends `rows.credit { batches: 1 }` after it has consumed each batch. A batch with no credit is a violation. A driver splits a large result over several batches; one row MUST encode within the line limit.
- **Order.** `rows.columns` (for a statement that returns rows), then batches, then the `session.execute` answer. Notices may come any time before the answer.
- **Cancellation.** `session.cancel` asks the driver to stop the session's running statement. The driver answers `{}` and ends the execution with the error `CANCELLED`. Batches that arrive for an execution the host just cancelled are dropped, not violations.
- A session's own `session.cancel` is the only way to cancel; the driver opens any extra connection it needs for that itself, through the relay.

## 8. Validation and errors

### 8.1 Every message is untrusted

Each side parses every message it receives against its schema. For the host these are **protocol violations**:

- a line that isn't UTF-8, isn't JSON, isn't a JSON-RPC message, or is over the limit;
- a request from the driver;
- a response to an id the host never sent, or whose result fails its method's schema;
- an unknown notification, one outside the negotiated version, or one whose params fail their schema;
- a batch with no credit, before its columns, for an execution that has finished, or with rows that fail the cell rules;
- a notification for a session the driver never opened;
- a session whose capabilities claim more than its manifest, or whose profile changes the lexer;
- a driver that stops reading its stdin (32 MiB waiting).

On a violation the host logs it once, kills the process, and fails every pending call with `CONNECTION_LOST`. It never tries to resynchronise. The next call starts the driver again (§9).

### 8.2 Errors

A failed request is answered with a JSON-RPC error:

- `-32601` (method not found): the host reports `UNSUPPORTED`.
- `-32000` with `data.code` one of `QUERY_ERROR`, `CONNECTION_REFUSED`, `CONNECTION_TIMEOUT`, `CONNECTION_LOST`, `AUTH_FAILED`, `TLS_ERROR`, `DATABASE_NOT_FOUND`, `CANCELLED`, `TIMEOUT`, `READ_ONLY_VIOLATION`, `UNSUPPORTED`, `INVALID_INPUT`, `NOT_FOUND` or `IO_ERROR`: that code.
- Any other code, or any other `data.code`: `QUERY_ERROR`. A driver can never name a code {brand} acts on, such as `EGRESS_DENIED` or `CONFIRMATION_REQUIRED`.
- An error that isn't `{ code: integer, message: string }`: `INTERNAL`.

`data` MAY also carry `engineCode` (the engine's own code, at most 32 characters), `position` (an offset in the statement's text), `detail`, `hint` and `retryable` (boolean). Everything else in `data` is dropped.

## 9. Limits

| Limit                                                                                    | Value                                      | When it is hit                                                              |
| ---------------------------------------------------------------------------------------- | ------------------------------------------ | --------------------------------------------------------------------------- |
| A line on stdout                                                                         | 16 MiB                                     | violation                                                                   |
| The handshake                                                                            | 10 s                                       | the start fails; the driver is listed unavailable (`handshake`)             |
| `session.open`                                                                           | `connectTimeoutMs` + 5 s                   | `TIMEOUT`; a late session is closed                                         |
| `session.close`                                                                          | 5 s                                        | the session is dropped as closed                                            |
| Bytes waiting in the driver's stdin                                                      | 32 MiB                                     | violation                                                                   |
| A `dialect.*` call                                                                       | 10 s                                       | `TIMEOUT`; the process stays                                                |
| A call with no cancel (introspection, administration, `currentDatabase`, `useDatabase`…) | 120 s                                      | `TIMEOUT`; the session is marked lost and closed                            |
| An answer to `session.cancel`                                                            | 5 s                                        | the execution fails with `CANCELLED`; the session is marked lost and closed |
| Batches in flight                                                                        | 2 credits, and 1 more per batch consumed   | violation                                                                   |
| Columns                                                                                  | 4,096                                      | violation                                                                   |
| Error text                                                                               | message 4 KiB, detail and hint 16 KiB each | cut                                                                         |
| Notices                                                                                  | 4 KiB each, 1,000 per execution            | cut; the rest are counted in one last notice                                |
| Introspection statements                                                                 | 64 KiB of SQL each, 1,000 per call         | cut; dropped                                                                |
| Relay sockets                                                                            | 8 open at once per session                 | the 9th is closed                                                           |
| stderr                                                                                   | lines of 8 KiB, 200 lines per 10 s         | cut; dropped and counted                                                    |

**Crashes.** When the process exits, its stdout ends, a write to it fails, or it breaks the protocol, every pending call fails with `CONNECTION_LOST` and every session is lost. The next call starts it again. After 3 crashes within 60 s, starts wait 1 s, 5 s, 30 s and then 60 s between tries; 10 minutes up resets the count. Nothing restarts by itself.

## 10. Network and secrets

### 10.1 The relay

For a session to a host that isn't this computer, the host opens a **relay**: a listener on `127.0.0.1` that dials the configured host through {brand}'s network gate, the same gate every built-in driver's sockets go through, which the user's Network page lists. `session.open`'s `host` and `port` are the relay's, and `upstream` is the configured host.

- The driver MUST open its database connections to the relay, and MUST connect before `session.open` answers. A session to a remote host whose relay accepted no connection by then is closed and fails: the driver didn't connect through {brand}'s network gate.
- A Unix socket, or a host on this computer (an SSH tunnel's local end included), gets no relay.
- Protocol 1.0 gives a driver no other network: no HTTP and no second host.

### 10.2 What the host sends the driver

- **Secrets:** only its own sessions' database password and TLS key, in `session.open`'s params over stdin. Never in arguments or the environment, never SSH secrets (the host holds the tunnel), never another connection's.
- **Environment:** an allowlist. Only `PATH`, `HOME`, `USERPROFILE`, `TMPDIR`, `TEMP`, `TMP`, `LANG`, every `LC_*`, `TZ`, `SystemRoot` and `windir` pass (on Windows, matched without case). Nothing else: no `AWS_*`, tokens, API keys or `SSH_AUTH_SOCK`.
- **Redaction:** every text the driver sends back is redacted with its live sessions' secrets before {brand} shows or logs it: stderr lines, error messages, details and hints, notices, introspection statements' `sql` and `error`, `ServerInfo.version` and `flavor`, `ExecuteResult.command`, and the driver's `name` and `version`. Rows are data and are not.

## 11. Security model

An external driver runs as the user. It can read {brand}'s data folder, open raw sockets, and decrypt every saved secret where safeStorage is per-user (DPAPI on Windows, libsecret on Linux). "The core sends it only its own sessions' secrets" says what the core sends; it isn't containment. Installing a driver means trusting it with the account. 5.1 checks integrity only: the binary is the one its manifest names, in a folder only the user can write. Until 5.2, the only gate is write access to `<dataDir>/drivers`. Sandboxing is deferred (Q2), and signing to 5.2 (§3.1.3).

What the protocol does guarantee:

- **The gate decides.** {brand} classifies every statement it runs on a driver's session itself, with the lexer the manifest fixes per engine; the driver never decides what is safe (§3.3, §5.4).
- **The driver can't impersonate {brand}.** It can't take a built-in or reserved engine id, URL scheme or file extension, name an error code {brand} acts on, or claim a feature outside protocol 1.0.
- **Honest drivers stay visible.** Their database traffic goes through the relay and the network gate. The relay check catches a driver that ignores it by mistake, not one that opens its own sockets on purpose.
- **Agents can't use external engines** in this version: a read-only connection's last barrier would be the driver's word.
- **Nothing runs a shell.** The binary is started by path with the manifest's arguments only, from a folder only the user can write, after its SHA-256 matches.
