# @suite/driver-sqlserver

The SQL Server driver (WP 5.3), on `tedious` 20.3.8, pinned exactly and patched (below). It connects to SQL Server 2017 and later, Azure SQL Database and Azure SQL Managed Instance with a SQL login. The core registers it in `packages/core/src/drivers/sqlserver.ts`; the docs call it a preview until it has run against a live SQL Server.

## Public API

- `sqlserverInfo`: the connection form (host, port, user, password, database, and **Strict encryption** among the advanced fields) and the capabilities.
- `parseSqlserverUrl()`: `mssql://user:password@host:port/database?encrypt=…` and the JDBC and Prisma form `sqlserver://host:port;database=…;user=…;password={…}`. The password goes into `secrets` only. `encrypt=false` gives TLS mode `disable`, `trustServerCertificate=true` gives `require`, `encrypt=strict` gives strict encryption, and anything else gives `verify-full`.
- `sqlserverDescriptor`: the `DriverDescriptor` (info, URL parser, dialect, sessions, cancel and plans). `capabilitiesFor` turns `databaseSwitchInSession` off on Azure SQL Database, which refuses `USE`, so the core opens a session per database there.
- `connectSqlserver()`, `SqlserverSession`, `cancelSqlserver()`, `createSqlserverDialect()`, `explainSqlserver()` and `normalizeShowplan()`.

## Connections

- **Sockets.** Every socket comes from the core's egress gate (`ConnectParams.socketFactory`), through tedious's `connector`, including the one for an Azure SQL redirect. The gate refuses a redirect's host, with a hint to set the server's connection policy to Proxy. Without a socket factory (external tools), tedious opens its own socket. The port is always set, so tedious never asks SQL Server Browser over UDP. A named instance (`host\instance`) is refused: use its port.
- **TLS modes.**

  | Mode                       | What it does                                                                                                                                                                                                       |
  | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
  | `disable`                  | Unencrypted TDS. The password is sent readable (LOGIN7 only obfuscates it), so it's allowed only to `localhost`, `127.0.0.0/8` or `::1`. That covers a server on this computer and the local end of an SSH tunnel. |
  | `prefer`, `require`        | Encrypted, without checking the certificate. `prefer` never falls back to plain text: a server that can't encrypt fails with TLS_ERROR.                                                                            |
  | `verify-ca`, `verify-full` | The certificate chain and the host name are checked (tedious always checks the name), with TLS 1.2 at least. The connection's CA file is used when it has one; otherwise Node's own store.                         |

  New and imported SQL Server connections start at `verify-full` (the app's form and the core's importers), and a certificate that fails its check gives TLS_ERROR with a hint to choose `require` for a self-signed local server. **Strict encryption** is TDS 8.0, TLS before anything else, and it needs a verify mode. Client certificates are refused: SQL Server doesn't sign in with them.

- **The login.** Only SQL logins: a user written `DOMAIN\user` is refused. The password goes only into tedious's `authentication.options.password`. The workstation name sent is the app's, never this computer's host name.

## Batches

One `execute` is one batch, sent with `execSqlBatch`, so temporary tables and `SET` options outlive it. A batch with parameters goes through `sp_executesql`, which scopes them to itself.

- **Results.** The first result set is streamed with backpressure: tedious pauses while `onRows` runs. Later result sets are read and dropped, with a notice that says how many. `PRINT` and other informational messages become notices.
- **Translated statements.** The core's transaction control is translated, since none of it is T-SQL:
  - `BEGIN` becomes `BEGIN TRANSACTION`;
  - `SAVEPOINT x` becomes `SAVE TRANSACTION x`;
  - `ROLLBACK TO SAVEPOINT x` becomes `ROLLBACK TRANSACTION x`;
  - `RELEASE SAVEPOINT x` sends nothing.
- **Plan-only EXPLAIN.** A batch whose first word is `EXPLAIN`, followed by a statement (sql-tools' `explainedBatch`), runs the rest between `SET SHOWPLAN_XML ON` and `OFF`. It returns one `QueryPlan` row per statement, and nothing in the batch runs.
- **Refused before sending.** A batch over 64 MB (UTF-16) is refused, and so is `GO <count>`.
- **The statement timeout** is the session's own timer, from sending the batch to its end, over every result set and every wait for `onRows`. When it fires, the session sends an attention and the batch fails with TIMEOUT. tedious's own request timer stops at the first packet, so it would let `SELECT 1 WAITFOR DELAY '01:00:00'` run for the hour.
- **Cancel** is an attention on the session's own socket: no new connection. Neither a cancel nor a timeout rolls back an open transaction.
- **Transaction state** follows the server. After an error inside a transaction, the session asks `XACT_STATE()`, and `-1` (doomed) gives `failed` until a ROLLBACK.

## Transaction control from the core

The core writes `BEGIN`, `SAVEPOINT x`, `ROLLBACK TO SAVEPOINT x` and `RELEASE SAVEPOINT x` for every engine: the CSV import uses the savepoint `suite_import`, and EXPLAIN ANALYZE inside a tab's transaction uses `suite_explain`. The session translates them (`src/batch.ts`), so the driver leaves `capabilities.savepoints` out, which means true: `SAVE TRANSACTION x` and `ROLLBACK TRANSACTION x` behave the same, and `RELEASE` sends nothing.

## Read-only sessions

SQL Server has no read-only session, so a read-only session has two layers of its own, on top of the core's safety gate.

1. **Before sending.** A batch must classify (sql-tools) as reads, session settings or transaction control. A transaction statement inside a batch with other statements is refused: put `GO` around it.
2. **On the server.** Unless the user opened a transaction, each batch runs between `BEGIN TRANSACTION` and `IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION`, after an error or a cancel too. `transactionState()` doesn't show this transaction. A session whose rollback fails is closed.

The rollback undoes DML and DDL that got past the classifier, such as a write inside a user-defined function or a trigger. It can't undo:

- sequence and identity values;
- `xp_cmdshell`, OLE automation and CLR code;
- anything run on a linked server;
- `KILL` and `SHUTDOWN`.

For a hard guarantee, connect with a login that has only `db_datareader`.

## Values

| SQL Server                                                          | Cell value                                               |
| ------------------------------------------------------------------- | -------------------------------------------------------- |
| `bigint`                                                            | a number inside ±(2^53 − 1), a `bigint` value outside it |
| `decimal`, `numeric`, `money`, `smallmoney`                         | exact `decimal` strings                                  |
| `date`, `time(n)`, `datetime2(n)`, `datetime`, `smalldatetime`      | text at their own precision, never shifted               |
| `datetimeoffset(n)`                                                 | the wall time at its own offset, with the offset         |
| `uniqueidentifier`                                                  | upper-case text                                          |
| binary types and CLR types (`geography`, `geometry`, `hierarchyid`) | bytes                                                    |
| `xml`, `sql_variant`                                                | `other`                                                  |

A type tedious doesn't know fails with a hint to CAST it to `nvarchar(max)`.

**Parameters** bind as `@__p1 … @__pN`.

- Decimals, dates and timestamps go as text in language-independent forms (`YYYYMMDD`, ISO 8601 with a `T`), and the server converts them exactly.
- Comparing an `nvarchar` parameter with a `varchar` column converts the column, which can turn an index seek into a scan. That is the cost of not knowing the column's type.

## The dialect

- `[name]` quoting, three-part names for another database, and literals in the forms every `DATEFORMAT` and `LANGUAGE` reads alike.
- Browsing pages with `OFFSET … FETCH`, ordered by `(SELECT NULL)` without a sort. Text filters compare `LOWER` on both sides, with `%`, `_`, `[` and `\` escaped.
- Row changes return rows with `OUTPUT`, `INTO` a table variable on a table with an enabled trigger. A value for an identity column is stored with `IDENTITY_INSERT`. rowversion and computed columns are never written.
- Structure changes:
  - defaults are named constraints (`DF_<table>_<column>`), whose names the introspector keeps in the table's info;
  - `NOT NULL` is always restated;
  - renames are `sp_rename`, and comments are `MS_Description` extended properties;
  - the generic types the core writes (`boolean`, `text`, `timestamp`, `uuid` …) become T-SQL's.

## Introspection

The sys catalog views, every value bound, every query reported. A database other than the session's is read through three-part names (`[db].sys.objects`) and catalog views only, never functions that answer for the session's database. Azure SQL Database refuses another database. One table or a whole schema takes the same six queries. A table's DDL is written from its structure, with a `GO` line after each statement. A module whose definition SQL Server doesn't return is refused: it is encrypted, or the login lacks VIEW DEFINITION on it. A user-defined type is written `[schema].[name]`, since anyone who can CREATE TYPE names it.

## Plans

- **Plan-only** runs the batch under `SET SHOWPLAN_XML ON`, which runs nothing. **Analysed** runs it under `SET STATISTICS XML ON` and drops the data result sets. Each setting is turned off in a `finally`.
- **Analysed plans and transactions.** The core runs ANALYZE inside a transaction it rolls back. A batch holding a transaction statement, or a `SET` of NOEXEC, PARSEONLY, FMTONLY or SHOWPLAN, which would stop that rollback running, is refused before anything is sent. A batch that still changes the server's transaction descriptor, as `EXEC('COMMIT')` does, fails with QUERY_ERROR: its changes may have been kept.
- `normalizeShowplan` reads the XML with `sax` in strict mode, with no external entities and no fetches. It builds the tree with a stack, capped at `EXPLAIN_MAX_NODES` and `EXPLAIN_MAX_DEPTH`. Plans over 16 MB in all are refused: the session cancels the batch once the plans it has received pass that size, and the parser never sees them.
- `test/explain/raw` holds hand-written showplans until the dev run captures the server's own.

## Not supported

- Windows (NTLM) and Kerberos logins.
- Azure Entra ID, until WP 5.19.
- Named instances by name (use the port).
- Client certificates.
- Backups (`capabilities.backup: null`).
- SQLCMD mode (`:r`, `:setvar`, `$(var)`).
- `GO <count>`.

## The tedious patch

`patches/tedious@20.3.8.patch` (`patchedDependencies` in `pnpm-workspace.yaml`) changes two files:

- `lib/value-parser.js`:
  - `decimal`, `numeric`, `money` and `smallmoney` are read as exact decimal strings (tedious divides them into a JS number);
  - a `datetimeoffset` keeps its offset, as a non-enumerable `offsetMinutes` (tedious reads it and drops it).
- `lib/connection.js`: `@azure/identity` loads only when an Entra credential is built, which this driver never does. Loading tedious then loads none of Azure's sign-in libraries and no HTTP client that would bypass the egress gate: only `@azure/core-auth`, the `@azure/core-util` and `@azure/abort-controller` it loads, and ts-http-runtime's internal util. The desktop build ships those and leaves out the rest (`apps/desktop/electron-builder.config.mjs`).

`test/tedious-patch.test.ts` checks both changes. Upstream issues asking for both changes haven't been filed yet. Each part of the patch goes when a tedious release has it.

## Tests

- `pnpm test:unit packages/driver-sqlserver` runs the unit tests. The session's tests use a stand-in for tedious (`test/support.ts`).
- The `*.integration.test.ts` files need SQL Server 2022 from the Docker test environment, which WP 5.3 PR 5 adds. They skip until it's there.
