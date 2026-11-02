# Connections and SSH

A connection is everything {brand} needs to reach one database server or file: the address, the user, TLS, an optional SSH tunnel, and how careful to be with it. This page covers the start page, creating and organising connections, passwords, TLS, SSH, startup SQL, pre-connect commands and opening connections in other ways.

## The start page

{applet.database} opens on its start page, where your saved connections live. Switch to it from anywhere with <kbd>⌥⌘1</kbd> / <kbd>Ctrl+Alt+1</kbd>, or by clicking its icon in the bar on the left.

<DocsScreenshot name="database-start" alt="The start page: the header with Import and New connection, a search box and environment filter, two recent connections under Jump back in, the connection list in two groups, and the This project, Bring your connections and Keyboard panels beside it" caption="The start page" />

From top to bottom:

- **The header** says how many connections and groups you have. **Import** opens a {brand} connection file or another app's connections, the folder button makes a **New group**, **More actions** has **Export connections…** and **Manage known SSH hosts…**, and **New connection** opens the [connection form](#the-connection-form).
- **Search and filter.** Type in **Search connections by name, host or database**, or pick an environment beside it (**All**, **Production**, **Staging** and the others you use, each with its count). While you search or filter, every group opens, **Jump back in** hides, and the list is titled **Results** with how many match.
- **Jump back in** shows the four connections you opened most recently, with where they point, their environment, their safe mode level and when you opened them. Production connections are outlined in red. Click a name to open the connection. Hover over a card, or move to it with <kbd>Tab</kbd>, for **New query**, which opens it in a new query tab, and **Browse tables**, which opens it and then [Open Anything](./navigation.md#open-anything).
- **All connections** lists every connection in its group, with columns for **Name**, **Where**, **Safety** and **Last used**. Each row shows the engine, the name and an environment badge, where it points (with a mark for an SSH tunnel and for TLS), the [safe mode](./safety.md) level it runs at, and when you last used it. A group's header shows how many connections it holds and a dot for each of their environments. Connections outside any group are listed under **Not in a group**.
- **Beside the list:** **This project** shows the connections linked to the environment you're working in, when the window has a Project (see [Projects and environments](../guide/projects.md)); **Link a connection…** opens the Project's overview to link one. **Bring your connections** lists the apps {brand} found connections in, with **Import** for each, and **Import a file…**. **Keyboard** shows a few shortcuts.

### Organise your connections

- **Create:** click **New connection** or press <kbd>⌘N</kbd> / <kbd>Ctrl+N</kbd>. To create one inside a group, click the **+** on the group's header.
- **Edit, duplicate, move, export or delete:** right-click a connection, or click the **…** at the end of its row, and choose **Edit…**, **Duplicate**, **Move to group**, **Export…** or **Delete…**. Deleting a connection also deletes its saved passwords.
- **Groups:** click the **New group** button in the header. Groups can hold other groups. Click a group's header to collapse or expand it; {brand} remembers which are collapsed. Right-click a group for **New connection in this group**, **New group inside**, **Rename…** and **Delete group…**. Deleting a group keeps its connections: they move up a level.
- **Reorder:** drag connections and groups to move them, into a group or between rows. If a move can't be saved, everything goes back where it was.

With the keyboard: the arrow keys move through the list, <kbd>→</kbd> and <kbd>←</kbd> expand and collapse groups, <kbd>Enter</kbd> connects, <kbd>F2</kbd> edits or renames, <kbd>Delete</kbd> deletes, and <kbd>Shift+F10</kbd> opens the row's menu.

### Your first connection

With no connections yet, the start page helps you make the first one.

<DocsScreenshot name="database-first-run" alt="The start page before any connection: a tile for each database engine, a box to paste a connection URL, and the apps to import connections from" caption="The start page: Connect your first database" />

- **Pick an engine:** click a tile (**DuckDB**, **libSQL / Turso**, **MySQL**, **MariaDB**, **PostgreSQL**, **SQLite** or **SQL Server**) to open the connection form with that engine chosen.
- **Or paste a connection URL** and click **Continue** to open the form filled in. A password in the URL is set to **Ask every time**, so it is only saved if you choose **Store**.
- **Import from other apps** lists the apps {brand} found connections in, with **Import** for each, and **Import a file…** for a {brand} connection file. See [Export and import connection files](#export-and-import-connection-files).

## The connection form

**New connection** and **Edit…** open the connection form. From top to bottom it has the engine, the connection's name, environment and colour, where the database is, then **TLS**, **SSH tunnel** and **Startup**. A SQLite file has no TLS or SSH tunnel.

<DocsScreenshot name="connection-form" alt="The New connection form for a PostgreSQL connection named shop-eu, in production, with its host, port, database, user and a password to store" caption="The connection form" />

- **Database engine:** ClickHouse, CockroachDB, DuckDB, libSQL / Turso, MySQL, MariaDB, PostgreSQL, Amazon Redshift (a preview), SQLite or SQL Server (a preview). The fields below change with the engine: a host, port, database and user for a server, a **Database file** for SQLite, a **Database or data file** for DuckDB (see [DuckDB and data files](#duckdb-and-data-files)), a host and an **Auth token** for libSQL (see [libSQL and Turso](#libsql-and-turso)), and ClickHouse **Settings** (see [ClickHouse](#clickhouse)). SQL Server has its own TLS rules (see [SQL Server and Azure SQL](#sql-server-and-azure-sql)). Less common options sit under **Advanced**. CockroachDB and Amazon Redshift take PostgreSQL's fields (see [CockroachDB and Amazon Redshift](#cockroachdb-and-amazon-redshift)).
- **Name** and **Group:** how the connection appears on the start page.
- **Environment:** local, development, testing, staging or production. It sets the default safe mode and the colour of the environment badge.
- **Safe mode:** **Use environment default**, or a level of your own. See [Safe mode](./safety.md).
- **Colour:** a colour for the connection, or **No colour (use the environment's)**. It colours the dot on the environment badge for local, development and testing, and the title bar's tint and top line for staging. Production is always red.

Fields marked with an asterisk are required, and {brand} checks them as you type, for example that a port is between 1 and 65535. **Save** saves the connection; **Test** tries it first (see [Test a connection](#test-a-connection)).

### Paste a connection URL

Paste a URL into the **Host** field, or click **Import from URL**, paste it and click **Fill in**. {brand} understands `postgres://`, `postgresql://`, `cockroachdb://`, `redshift://`, `mysql://`, `mariadb://`, `sqlite://`, `libsql://`, `clickhouse://`, `ch://`, `duckdb://`, `mssql://` and `sqlserver://` URLs, and plain file paths for SQLite and DuckDB: a file's extension says which. Query options such as `sslmode` fill in the matching fields.

## Passwords and other secrets

Passwords, SSH passwords and key passphrases are encrypted with your operating system's secret storage: the Keychain on macOS, the Data Protection API on Windows, and the keyring (such as GNOME Keyring or KWallet) on Linux. {brand} never stores them in plain text and never shows a saved one again:

- A saved password appears as **Saved — type to replace**. Type to replace it, or click **Delete the saved value** to remove it when you save.
- Beside each one, choose **Store** to save it, or **Ask every time** to be asked each time you connect. When {brand} asks, you can tick **Remember it** to save it from then on.
- Exported connection files never contain passwords or passphrases.

::: warning Linux without a keyring
If no keyring is running, {brand} can't protect saved passwords well, and the form says so. New passwords are then asked for every time unless you choose to store them. Install and unlock a keyring, then restart {brand}. See [Troubleshooting](../troubleshooting.md).
:::

## TLS

Under **TLS** in the form, choose a **Mode**:

<DocsScreenshot name="connection-tls" alt="The TLS part of the connection form, set to Require and verify the CA and host name, with a CA certificate file chosen" caption="The connection form: TLS" />

| Mode                                        | What it does                                                             |
| ------------------------------------------- | ------------------------------------------------------------------------ |
| **Off**                                     | Never use TLS                                                            |
| **Prefer**                                  | Use TLS when the server offers it                                        |
| **Require**                                 | Always use TLS, without checking the server's certificate                |
| **Require and verify the CA**               | Check that a trusted authority signed the server's certificate           |
| **Require and verify the CA and host name** | Also check that the certificate matches the host name. The safest choice |

For the verify modes, choose a **CA certificate** file if your server uses its own authority. If the server asks for a client certificate, choose the **Client certificate** and **Client key** files. Type a path, or click **Browse…**.

## libSQL and Turso

A **libSQL / Turso** connection reaches a Turso database, or a libSQL server you run yourself (`sqld`, or `turso dev` on your computer), over HTTPS. You browse, query and edit it as you would a SQLite file: libSQL is SQLite on a server.

- **Host** and **Port:** the database's host, such as `mydb-myorg.turso.io`, and 443. Paste a `libsql://` URL into **Host** to fill the form, such as `libsql://mydb-myorg.turso.io?authToken=…`: the token goes into **Auth token**, never into the connection's settings.
- **Auth token:** a database token, from `turso db tokens create`. It's a secret, stored and protected like a password, and sent only to the server. For a production database, a read-only token (`turso db tokens create --read-only`) makes the server refuse every change.
- **Namespace**, under **Advanced:** only for a self-hosted server with namespaces, to choose one of its databases. Leave it empty for Turso.
- **TLS:** every mode but **Off** is HTTPS, with the server's certificate and host name checked against the certificate authorities {brand} ships with. **Off** is plain HTTP, allowed only to a server on this computer (`libsql://127.0.0.1:8080?tls=0`) or inside an SSH tunnel. CA and client-certificate files aren't supported yet, and HTTPS can't go through an SSH tunnel: choose **Off** to send plain HTTP inside the tunnel.

Every request goes to the connection's own host and shows in the **Network** ledger (see [Settings](../guide/settings.md#network)). What differs from a SQLite file:

- A libSQL server keeps a session only while it's in use. An open transaction stays open while you work; a session left idle for a few seconds reconnects on its next statement and runs the connection's startup SQL again, so temporary tables don't survive a pause.
- A statement's result comes back whole, and a libSQL server returns at most 10 MB per statement unless it's configured otherwise. For more, add a `LIMIT`, or open the table, which pages.
- **Cancel** stops the wait at once, but the server may still finish the statement.
- Vector columns (`F32_BLOB(3)` and libSQL's other vector types) show as binary, with their declared type; `SELECT vector_extract(col)` shows a vector as text.
- `ATTACH` and `VACUUM INTO` are refused, as for SQLite, and there's no backup.
- A local libSQL file opens as a SQLite connection: choose **SQLite** and pick the file.

## DuckDB and data files

A **DuckDB** connection runs DuckDB inside {brand}, with no server. Its **Database or data file** decides what opens:

- a **DuckDB database** (`.duckdb`, `.ddb`, or any other name): browse, query and edit it as you would a SQLite file. Under **Advanced**, **Create the file if it does not exist** makes a new one; **New…** beside the field turns it on for you;
- **`:memory:`:** a private database that lives only while you're connected;
- a **Parquet, CSV, TSV or JSON file** (`.parquet`, `.csv`, `.tsv`, `.json`, `.jsonl`, `.ndjson`): an in-memory database with one view over the file, named after it (`orders.parquet` is the view `orders`). Open it to page through the rows, or query it with SQL; a large file streams, so a query over a gigabyte of Parquet starts showing rows at once. The file itself is never changed.

Quick connect and the command line take these files' paths too, and so does double-clicking a `.duckdb` or `.ddb` file. A connection whose safe mode is read-only opens the file read-only when it's the first to open it, and refuses every statement that writes.

**What's locked, and why.** A DuckDB connection reaches only its own file. DuckDB could otherwise read any file on your computer, write files, fetch from the web or load extensions, so {brand} turns all of that off before anything runs, and no SQL can turn it back on:

- `ATTACH`, `COPY`, `EXPORT DATABASE`, `IMPORT DATABASE`, `INSTALL` and `LOAD` are refused. To read another file, open it as its own connection. To export, use **Export** on a result or a table, which asks where to save.
- Reading other files (`read_csv('other.csv')`, `FROM 'other.parquet'`), web addresses (`https://`, `s3://`) and extensions all fail.
- Settings are per connection: only `SET TimeZone` is allowed, and `SET GLOBAL` is refused.
- A database file whose own views or macros would change the whole database, run SQL built as text, or replace one of DuckDB's own functions doesn't open.

**Values.** Big integers and decimals are exact. `TIMESTAMP WITH TIME ZONE` shows in UTC. `LIST`, `ARRAY`, `STRUCT`, `MAP` and `UNION` values show, copy and export as JSON.

**What differs from SQLite and PostgreSQL:**

- DuckDB can add, change, rename and drop columns, add a primary key to a table without one, add and drop indexes, and set comments. It can't add or drop a foreign key, check or unique constraint on an existing table, or drop a primary key: create a new table with it and copy the rows across. A table with an index can only gain columns and defaults until you drop the index.
- Foreign keys can't use `ON DELETE CASCADE`, `SET NULL` or `SET DEFAULT`.
- A `PIVOT` needs its values listed (`PIVOT t ON city IN ('Amsterdam', 'Brussels')`).
- Plans and analysed plans show in **Explain**. **Cancel** stops a query within a second.
- There's no backup: copy the file while no connection has it open.

## SQL Server and Azure SQL

::: info Preview
SQL Server support is a preview: it hasn't been checked against a live SQL Server yet.
:::

A **SQL Server** connection reaches SQL Server 2017 or later, Azure SQL Database or Azure SQL Managed Instance, and signs in with a SQL login: a user name and a password.

- **Host** and **Port:** the server's host name and port, 1433 unless it was changed. A named instance (`db.example.com\SQLEXPRESS`) is reached by its own port, which SQL Server Configuration Manager shows. Paste a `mssql://` or `sqlserver://` URL into **Host** to fill the form, such as `mssql://sa@db.example.com:1433/shop` or `sqlserver://db.example.com:1433;databaseName=shop;user=sa`. A password in the URL goes into **Password**, never into the connection's settings.
- **Database:** the database to open; `master` if you leave it empty. On Azure SQL Database, which can't switch databases in a session, each database you open gets a session of its own.
- **TLS:**
  - A new SQL Server connection starts at **Require and verify the CA and host name**, and so does an imported one, unless the other app trusted the server's certificate, which becomes **Require**. If the certificate can't be checked, the test says so.
  - **Prefer** and **Require** encrypt the connection without checking the server's certificate, which suits a local server with a self-signed one. Unlike PostgreSQL's, SQL Server's **Prefer** never falls back to an unencrypted connection: a server that can't encrypt fails to connect. The form's TLS section says this too.
  - **Require and verify the CA** also checks the host name, as **Require and verify the CA and host name** does.
  - **Off** sends everything unencrypted, the password included, so it's allowed only to a server on this computer or inside an SSH tunnel.
  - **Strict encryption (TDS 8.0)**, under **Advanced**, starts TLS before anything else, as a server set to force strict encryption requires. It needs one of the verify modes.
  - SQL Server doesn't sign in with client certificates, so a connection with a client certificate or key is refused.
- Windows sign-ins and Microsoft Entra ID aren't supported yet.

Every connection goes to the connection's own host and port and shows in the **Network** ledger. Inside Azure, Azure SQL Database may redirect a connection to another server, which {brand} refuses: set the server's connection policy to **Proxy**, or connect from outside Azure.

**Scripts and `GO`.** SQL Server runs a script batch by batch, and {brand} splits scripts at `GO` lines, as SQL Server's own tools do, in the editor and in SQL files. Variables (`DECLARE @id int`) last for one batch. A batch shows its first result; later results in the same batch are counted in a notice, so put a `GO` line between queries to see each. A repeat count (`GO 5`) isn't supported. Safe mode looks at every statement in a batch: `SELECT 1 DELETE FROM orders` asks as a delete does, and `EXEC` and SQL held in a string count as unknown.

**Read-only.** SQL Server has no read-only session. A connection whose safe mode is read-only refuses, before sending, any batch that isn't a read, and runs each batch it does send inside a transaction it then rolls back. That undoes changes to data and structure that slip through, but it can't undo:

- sequence and identity values;
- `xp_cmdshell`, OLE automation and CLR code;
- anything run on a linked server;
- `KILL` and `SHUTDOWN`.

For a hard guarantee, connect with a login that has only the `db_datareader` role. Agents (see [MCP](../guide/mcp.md)) and deploy smoke checks read a SQL Server connection only when its safe mode is read-only.

**Values.** `bigint`, `decimal`, `numeric`, `money` and `smallmoney` are exact. Dates and times keep their own precision, and a `datetimeoffset` keeps its offset. `uniqueidentifier` shows as text, binary columns as bytes, and `xml` and `sql_variant` as text.

**What differs from PostgreSQL and MySQL:**

- **Edit definition** opens a view, procedure, function or trigger as `CREATE OR ALTER`, which keeps its permissions.
- Plans and analysed plans show in **Explain**.
- **Cancel** and the statement timeout stop a batch within a second, but neither rolls back an open transaction.
- A SQL export holds at most 1,000 rows in one `INSERT`, and ends every 1,000 statements with a `GO` line.
- There's no backup and restore yet: export the tables instead.

## CockroachDB and Amazon Redshift

Both speak PostgreSQL's protocol, so their connections take PostgreSQL's fields, TLS modes, certificate files and SSH tunnels. {brand} still treats each as its own engine: it reads their catalogs, plans and SQL as they do, and offers only what each can do.

### CockroachDB

A **CockroachDB** connection defaults to port 26257; its database is usually `defaultdb`, which the form suggests. Paste a `cockroachdb://` URL to fill the form. A **PostgreSQL** connection, or a `postgresql://` URL, that reaches CockroachDB works too: {brand} sees CockroachDB once it connects, and the connection header says so ("CockroachDB CCL v25.4.18"). {brand} is tested against CockroachDB 25.4.

What differs from PostgreSQL:

- **Keys.** A table created without a primary key gets a hidden `rowid` key from CockroachDB. {brand} keeps it hidden, so such a table isn't editable, as a PostgreSQL table without a key isn't. A key filled by `unique_rowid()` counts as generated: leave it empty when you add a row.
- **Schema changes run one statement at a time.** CockroachDB commits an open transaction before a schema change, so the structure editor's changes and generated scripts run statement by statement, as on MySQL, and the review says so. The same goes for SQL you type: a `CREATE`, `ALTER` or `DROP` inside your own `BEGIN` commits the transaction first, and a `ROLLBACK` after it can't undo it.
- **Retries.** CockroachDB may ask for a transaction to be retried (error `40001`). Its hint says "CockroachDB asked for this transaction to be retried. Run it again."
- **Plans** show as a tree, with estimated and actual rows and full scans marked. **Analyze** runs the statement and rolls it back, so it isn't offered for a schema change: CockroachDB commits schema changes at once.
- **Cancel** and the statement timeout stop a query within a second.
- **Server activity** lists running queries and sessions and cancels them, and its **Server** view lists the session's settings. **Locks**, the server's status and users are hidden, and there are no partitions or foreign tables.
- **Backup** isn't offered: `pg_dump` can't read CockroachDB. Use CockroachDB's own `BACKUP`.
- **The safety gate** reads CockroachDB's own SQL on every PostgreSQL-family connection: a `DELETE` inside `SELECT * FROM [DELETE … RETURNING id]`, `UPSERT`, `SET CLUSTER SETTING`, `crdb_internal` function calls and `EXPLAIN ANALYZE` of a write all count as writes. `EXPORT`, `IMPORT`, `BACKUP`, `RESTORE`, `CANCEL` and job control count as possible writes, and a read-only connection refuses them: CockroachDB's own read-only mode doesn't stop them.

### Amazon Redshift (preview)

Amazon Redshift is a **preview**: it hasn't been checked against a live Amazon Redshift cluster yet, and the form says so. It works from what AWS documents.

An **Amazon Redshift** connection defaults to port 5439 and the TLS mode **Require and verify the CA and host name**: Redshift's certificates come from public authorities, so nothing else is needed. Plain text goes only to a server on this computer, or through an SSH tunnel: **Off** to any other host is refused, and **Prefer** never falls back to plain text. Its database is usually `dev`, which the form suggests. Paste a `redshift://` URL to fill the form. Sign in with a database user and password; IAM sign-in isn't offered yet. A **PostgreSQL** connection that reaches Redshift is refused with "For Amazon Redshift, choose the Amazon Redshift engine", and the other way round.

What differs from PostgreSQL:

- **What you can browse.** Databases, schemas, tables, views, materialized views, functions and procedures. Redshift has no indexes, triggers, sequences or user-defined types, so none show, and nothing offers to add an index.
- **The Info tab** shows a table's distribution style and key and its sort key. Primary, unique and foreign keys show as Redshift reports them, marked **Not enforced**: Redshift doesn't check them, so duplicate rows can exist.
- **DDL** comes from Redshift's `SHOW TABLE`, `SHOW VIEW` and `SHOW PROCEDURE`.
- **Values.** `SUPER` shows as JSON and `VARBYTE` as binary. `GEOMETRY`, `GEOGRAPHY` and `HLLSKETCH` show as text. Query results aren't editable; open the table to edit its rows.
- **Edits** commit and reload the page, since Redshift has no `RETURNING`.
- **Structure changes** that Redshift can't make are refused in the review, before anything runs, with the reason: an index, a `CHECK` constraint, a `NOT NULL` or default change, `IDENTITY` on an existing column, and any type change but a longer `VARCHAR`. Each runs statement by statement.
- **Importing a CSV file** can't skip bad rows inside one transaction, since Redshift has no savepoints: import without a transaction, or stop at the first bad row. The import wizard turns the transaction off when you choose to skip bad rows.
- **Plans** show the estimated tree. **Analyze** is hidden: Redshift has none. Server activity and users are hidden too.
- **Read-only.** Redshift has no read-only session setting {brand} can rely on, so a read-only connection's only guard is {brand}'s safety gate, which refuses every statement that isn't a read. For that reason agents (see [MCP](../guide/mcp.md)) read a Redshift connection only when its safe mode is **Read-only**, and {applet.deploy}'s smoke checks don't run against it.
- **Reads that reach the network.** A Lambda UDF or a query on a federated schema reaches another service from what looks like a read. Read-only stops writes, not those calls: give the connection a database user that can't run them.
- **The safety gate** reads Redshift's strings as Redshift does, where a backslash escapes the next character. A batch that reads differently with and without that rule counts as destructive. `UNLOAD` and `COPY` count as writes, and `UNLOAD … CLEANPATH` or `ALLOWOVERWRITE`, which delete files in S3, as destructive.

## ClickHouse

A **ClickHouse** connection reaches ClickHouse 25.3 or later, on your own server or ClickHouse Cloud, over ClickHouse's HTTP interface. You browse, query, export and see structure as on any server; ClickHouse's own rules make a few things different, below.

- **Host** and **Port:** a host name or IP address, such as a ClickHouse Cloud service's. With **Port** empty, {brand} uses 8443 for HTTPS, or 8123 for plain HTTP to a server on this computer. Paste a `clickhouse://` or `ch://` URL into **Host** to fill the form, such as `clickhouse://default@abc123.eu-west-1.aws.clickhouse.cloud/default`: the password goes into **Password**, never into the connection's settings, and `?secure=false` asks for plain HTTP.
- **User** and **Password:** `default` when **User** is empty. The password is sent only to the server, in a sign-in header, never in a URL, and never appears in an error message or a log.
- **Database:** the database to start in, `default` when empty. `USE other` switches it.
- **Settings**, under **Advanced:** ClickHouse settings sent with every statement, one `name=value` per line, such as `max_threads=4`. Settings that {brand} sets itself, such as the output format, `readonly` and `max_execution_time`, are refused. Settings in a URL's query string fill this field.

**TLS.** Every mode but **Off** is HTTPS, with the server's certificate and host name checked against the certificate authorities {brand} ships with, so a new connection starts at **Require and verify the CA and host name**: ClickHouse Cloud's certificates come from public authorities, and nothing else is needed. **Prefer** and **Require** verify the certificate too. Plain HTTP goes only to this computer: **Off** to any other host is refused before anything is sent, and **Prefer** to `localhost` or `127.0.0.1` sends plain HTTP, since a local server listens on 8123 without TLS. CA and client-certificate files aren't supported yet.

**SSH tunnels.** HTTPS can't go through an SSH tunnel yet: through a tunnel, choose **Off**, which sends plain HTTP inside the tunnel, and enter the server's HTTP port, **8123**, in **Port**. With the port empty the tunnel goes to 8443, the server's HTTPS port, where plain HTTP fails; the error says to enter 8123. Any other mode through a tunnel is refused before anything is sent, so the password never leaves the bastion unencrypted.

**ClickHouse Cloud.** Enter the service's host with **Port** empty and leave TLS as it is. A service that was idle wakes on the first request, which can take longer than the connection's timeout: try again.

Every request goes to the connection's own host and shows in the **Network** ledger (see [Settings](../guide/settings.md#network)). What differs from other servers:

- **Sessions.** ClickHouse's HTTP interface keeps nothing between requests, so {brand} keeps a session's database, its `SET` settings and its role itself and sends them with every statement. They survive a load balancer and a reconnect. Temporary tables need a server session, so `CREATE TEMPORARY TABLE` is refused: use a regular table, a subquery or `WITH`.
- **No transactions.** Each statement takes effect on its own. `BEGIN`, `COMMIT` and `ROLLBACK` are refused, the query tab has no transaction controls, and a CSV import doesn't offer **In one transaction**.
- **Editing is off.** ClickHouse runs updates and deletes later, as background mutations, so the grid can't show what an edit did. Tables open read-only, with the reason above the grid, and without **Add row** or **Delete**. Change rows with `ALTER TABLE … UPDATE` or `DELETE` in a query; the safety gate counts them as writes, and one that changes every row as destructive.
- **Structure changes** are limited to adding, renaming and dropping columns, column and table comments, creating a table (sorted by its primary key), creating a database, and dropping, renaming and truncating tables. The structure editor hides the rest: there are no index, constraint, foreign key or trigger sections, and no primary-key toggle. An existing column's type, nullability and default change with a mutation that rewrites the table, so those fields are disabled: run `ALTER TABLE … MODIFY COLUMN` in a query. The review shows a warning for each change.
- **Edit definition** opens a view as `CREATE OR REPLACE VIEW`. A materialized view can't be replaced, so it opens as reported, after a comment that says to change its query with `ALTER TABLE … MODIFY QUERY`.
- **Results** stream as they arrive, and a running statement shows how many rows it has read ("Read 12.3 M of ~100 M rows · 96 MiB"). Big integers and decimals are exact, and `DateTime` values show in the column's time zone. Text that isn't valid UTF-8 shows replacement characters: read binary values with `hex(col)`.
- **Cancel** and the statement timeout stop a running statement within 2 seconds. A write that's stopped keeps what it already wrote.
- **Read-only.** A read-only connection asks the server to refuse every write (ClickHouse's `readonly = 2`), and {brand} refuses non-reads before sending them, along with calls such as `url()`, `s3()` or `remote()` that reach outside the server. So agents (see [MCP](../guide/mcp.md)) and {applet.deploy}'s smoke checks read ClickHouse at any safe mode, with the server enforcing it, but agents can't write to it: it has no transactions to cap their writes. A user whose profile sets `readonly = 1` is refused when you connect, since it can change no setting: use a user with `readonly = 2`, which is read-only too. A table that already reaches outside, such as one with the `URL` or `S3` engine, still does when you select from it.
- **The safety gate** reads ClickHouse's SQL as the server does. `ALTER TABLE … UPDATE` and `DELETE` count as writes; `SYSTEM`, `KILL`, `OPTIMIZE`, `BACKUP`, `RESTORE` and calls that reach outside the server count as possible writes, which a read-only connection refuses.
- **Plans** show as text, from `EXPLAIN indexes = 1`. There's no backup, server activity view or user management yet.

## SSH tunnels

Turn on **Connect through SSH**, below TLS. {brand} then reaches the database through one or more SSH servers, often called bastions or jump hosts. The route shows beside the switch, such as "via bastion-a.example.com → bastion-eu".

<DocsScreenshot name="connection-ssh" alt="The SSH tunnel part of the connection form with two hops: the first by host and user, the second by an SSH config alias" caption="The connection form: SSH tunnel" />

For each hop, enter the **Host**, **Port** and **User**, or an **SSH config alias**: a `Host` entry from your `~/.ssh/config`, which the field suggests as you type. Its settings, including `ProxyJump`, apply, and anything you type in the other fields wins over them.

**Authentication** can be:

| Method                       | What it does                                                                                               |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------- |
| **Automatic (like OpenSSH)** | Tries your SSH agent, then your key files, then keyboard-interactive, then asks for a password             |
| **SSH agent**                | Uses keys from your agent: `ssh-agent` on macOS and Linux, Pageant or the Windows OpenSSH agent on Windows |
| **Private key**              | A **Private key file**, with its **Key passphrase** if it has one                                          |
| **Password**                 | An **SSH password**                                                                                        |
| **Keyboard-interactive**     | Answers the server's questions, such as a two-factor code, in a dialog titled **The SSH server asks**      |

**Several hops:** click **Add hop**, up to five. {brand} connects through them in order. The arrows at the top of a hop move it up or down (**Move hop up**, **Move hop down**), and the bin removes it (**Remove hop**).

In the main fields, enter the database host as the last hop sees it, such as `localhost` or `10.0.0.5`.

**Staying connected:** {brand} sends keepalive messages through the tunnel every 15 seconds, and reconnects on its own if the tunnel drops. You can change the interval in **Settings → Connections → SSH keepalive**.

### Known hosts

{brand} checks every SSH server's host key, so you know you're talking to the right machine.

- **A new server:** {brand} asks **Trust this SSH server?** and shows the host, port, key type and fingerprint. Check the fingerprint with the server's administrator, then choose **Accept and save**, or **Accept once** to trust it only for now. If you can't check it, cancel.
- **A changed key:** {brand} refuses to connect, every time. A changed key can mean someone is intercepting the connection. If the administrator confirms the key really changed, remove the old key (below), connect again and check the new fingerprint.

<DocsScreenshot name="ssh-host-key" alt="The Trust this SSH server? dialog showing a bastion's host, port, key type and fingerprint, with Cancel, Accept once and Accept and save" caption="Trust this SSH server?" />

To see the keys {brand} trusts, choose **Connection → Manage known SSH hosts…**, or **Manage known SSH hosts…** in the start page's **More actions** menu. Keys you saved in {brand} can be removed there: the next connection to that server asks you to check its key again. Keys from your own `~/.ssh/known_hosts` are trusted too, and shown read-only: {brand} never changes that file.

<DocsScreenshot name="known-hosts" alt="The Known SSH hosts dialog: one key from ~/.ssh/known_hosts marked read-only, and one saved in the app with a button to remove it" caption="Known SSH hosts" />

## Startup SQL

Click **Startup**, at the bottom of the form, to give a connection **Startup SQL**: statements {brand} runs on every new database session right after it connects. Use it for session settings such as a schema search path, a time zone, a statement timeout or a role. The same section has the [pre-connect command](#pre-connect-command). While it's closed, a line beside it says what's set, such as "Startup SQL: 2 statements · Pre-connect: aws".

<DocsScreenshot name="connection-startup" alt="The Startup section of the connection form: two SET statements marked as allowed, and Run a command before connecting turned on with the aws command and its arguments" caption="The connection form: Startup" />

```sql
SET search_path = app, public;
SET statement_timeout = '30s';
```

**What's allowed:** session settings (`SET`, `RESET` of one setting, `SET ROLE`, and SQLite pragmas such as `PRAGMA foreign_keys = ON`) and reads (`SELECT`, `SHOW`). Rows a read returns are dropped; more than 1,000 fails the startup. Up to 20 statements and 10,000 characters. Under the editor, {brand} says how many statements it found and that they're allowed.

**What's refused**, as you type and again when you save:

- writes (`INSERT`, `UPDATE`, `DELETE`…), schema changes (`CREATE`, `ALTER`, `DROP`…) and transactions (`BEGIN`, `COMMIT`…);
- anything that would turn read-only mode off, such as `SET default_transaction_read_only = off`, `SET SESSION TRANSACTION READ WRITE`, `RESET ALL` or `PRAGMA query_only = OFF`;
- on MySQL and MariaDB: `SET autocommit`, which would leave every session inside a transaction; `SET GLOBAL`, `SET PERSIST` and `@@global.` assignments, which change the server rather than the session; and `USE`: choose the connection's **Database** instead;
- on MySQL and MariaDB, executable comments (`/*! … */` and `/*M! … */`), because the server runs or skips what's inside them depending on its version;
- on PostgreSQL, MySQL and MariaDB, a backslash anywhere, even in a comment, because the server's settings decide whether it escapes a quote;
- on SQLite: `ATTACH` and `load_extension`.

A refused statement is listed under the editor with the reason, and **Save** stays disabled until you fix it.

**When it runs:** on every new session of the connection: the one that loads the object tree, each query tab's, each background job's, and every reconnect after a dropped connection. It runs through the same safety checks as everything else and never asks for confirmation, at any safe mode. On a **Read-only** connection, {brand} makes the session read-only again after it. A database or schema you pick in a tab still wins over the startup SQL.

Each statement appears in the [console log](./history.md) with the origin **Startup**. If one fails, that session doesn't open, and the error starts with the statement's number ("Startup SQL, statement 2: …"). **Test** shows a **Startup SQL** step after **Authentication**; testing a saved connection logs its statements to the console log too, and the test is read-only when either the form or the saved connection is **Read-only**.

A change applies to new sessions only: close the connection and open it again to apply it everywhere. Backup, restore and other external tools such as `pg_dump` and `mysqldump` don't run the startup SQL.

## Pre-connect command

Turn on **Run a command before connecting**, under **Startup**, to run a program on your computer each time the connection opens. Its output can be the password, or the user and the password, so short-lived credentials such as cloud database tokens work without storing anything.

- **Command:** a program name, which {brand} looks up on your `PATH` (on macOS and Linux also in `/opt/homebrew/bin`, `/usr/local/bin` and `~/.local/bin`, which an app started from the Dock or a launcher often misses), or a full path: type it or click **Choose…**.
- **Arguments:** one box per argument, passed to the program exactly as typed; **Add argument** adds one. There's no shell, so nothing is expanded: no variables, `~`, wildcards, pipes or quotes. **Paste a command line…** splits a line you paste into the command and its arguments, for you to check; it expands nothing either.
- **Placeholders:** `{host}`, `{port}`, `{user}` and `{database}` inside an argument become the connection's values: the database's own host, even through an SSH tunnel. A placeholder with no value, such as `{database}` when the connection has none, stops the opening before anything runs. Values are put in as they are, unescaped, so a program such as `sh -c` or `cmd.exe /c` would hand `{host}`, `{user}` or `{database}` to a shell as it is: don't make the command a shell (a script can read the `SUITE_DB_*` variables instead).
- **Use output:**
  - **As the password (first line)**: the first line the program prints.
  - **As user and password (JSON)**: a JSON object with a `password` and, optionally, a `user` or `username`, at the top level or under `data`, as `vault read -format=json` prints. That user is used for this opening only; it isn't saved or shown.
  - **Not at all**: the program only has to succeed, for example to refresh a sign-in. It's the only choice for engines without a password, such as SQLite.

  Empty output, output over 64 kB or JSON that can't be read fails the opening, and the output is never shown.
  While the command provides the password, the password field says **Provided by the pre-connect command**. A saved password is kept, but not used.

- **Timeout:** 1 to 300 seconds, 30 by default. **Folder:** where the program runs, your home folder by default.
- **Environment:** extra variables for the program (**Add variable**), such as `AWS_PROFILE`, `VAULT_ADDR` or `KUBECONFIG`. Names that look secret (containing `password`, `secret`, `token`, `credential`, `private_key`…) are refused, because variables aren't stored encrypted: let the tool sign in itself. The program also gets `SUITE_DB_ENGINE`, `SUITE_DB_HOST`, `SUITE_DB_PORT`, `SUITE_DB_USER` and `SUITE_DB_NAME` (so names starting with `SUITE_DB_` are reserved for those), and never the `PGPASSWORD`, `PGPASSFILE` or `MYSQL_PWD` of your own environment.

**When it runs:** when the connection opens, before any SSH tunnel; the opening dialog says **Running the pre-connect command…**, and **Cancel** stops it. **Test** runs it as its first step, **Pre-connect command**, and shows the path it found. It runs once per opening, and again when a new session (a new tab, a reconnect) is refused because the credentials expired: once per session, and not within 30 seconds of the last run. That's how a 15-minute token renews itself. Backups and restores run it for fresh credentials, because their tools can't retry.

**Asking first:** before a new or changed command runs for the first time, {brand} shows a system dialog with the connection, the program, each argument, the folder and your variables. Each value is in double quotes, so `""` is an empty argument, and a run of spaces or a space at either end shows as `\u{0020}`. Choose **Run** only for a command you recognise; **Cancel** stops the opening, and {brand} says the pre-connect command wasn't run. A command too long to review in the dialog, over 2,048 characters or 40 lines (the program, the folder and each argument and variable count), is refused without asking: put it in a script file and make that the command.

{brand} asks again whenever the command, its arguments, folder, variables or output change, or the connection's host, port, user or database does. The approval doesn't cover the SSH tunnel, the socket or the TLS settings: an approved command runs again through a different SSH hop, or with TLS turned off, without asking again.

**Where the output goes:** only into the connection's sign-in, in memory, until you close it. {brand} never saves, logs, shows or copies it. When the program fails, the error shows its exit code and the end of what it printed as errors, with the output, the user name, your variables' values and the values of variables it inherited whose names look secret (such as `VAULT_TOKEN` or `AWS_SECRET_ACCESS_KEY`) blanked out.

The command is never exported to a connection file, and an import never sets one. **Duplicate** copies it.

::: warning Windows
Only programs (`.exe` and `.com` files) run, directly. Batch files (`.cmd` and `.bat`) are refused, because they need a shell: that includes the Azure CLI (`az`) and the Google Cloud CLI (`gcloud`) on Windows, so those examples work on macOS and Linux only in this version. For a PowerShell script, set **Command** to `powershell.exe` and the arguments to `-File` and the script's path. A full path needs a drive letter (`C:\tools\token.exe`): network and device paths (`\\server\share\…`, `\\?\…`) and paths without a drive letter (`\tools\token.exe`) are refused, for the command and the folder.
:::

### Examples

| Service                       | Command  | Arguments                                                                                                           | Use output           |
| ----------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------- | -------------------- |
| AWS RDS with IAM sign-in      | `aws`    | `rds` `generate-db-auth-token` `--hostname` `{host}` `--port` `{port}` `--username` `{user}` `--region` `eu-west-1` | As the password      |
| Azure Database with Entra ID  | `az`     | `account` `get-access-token` `--resource-type` `oss-rdbms` `--query` `accessToken` `-o` `tsv`                       | As the password      |
| Google Cloud SQL with IAM     | `gcloud` | `sql` `generate-login-token`                                                                                        | As the password      |
| HashiCorp Vault, dynamic user | `vault`  | `read` `-format=json` `database/creds/readonly`                                                                     | As user and password |
| 1Password                     | `op`     | `read` `op://Databases/Production/password`                                                                         | As the password      |

Use your own region, Vault path and 1Password item. Each tool must be signed in already (`aws sso login`, `az login`, `gcloud auth login`, `vault login`, `op signin`), or able to sign in within the timeout: one that opens a browser works, one that waits for typed input fails, because the program gets no input.

**A script in a file:** for anything that needs pipes, variables or quoting, write a script and make it the command. On macOS and Linux, make it executable (`chmod +x`) and start it with a `#!` line:

```sh
#!/bin/sh
# Prints the database password for the connection's user.
set -eu
vault kv get -format=json "secret/databases/$SUITE_DB_USER" | jq -r .data.data.password
```

## Test a connection

Click **Test** at the bottom of the form. Nothing is saved: {brand} tries the form as it is, with the passwords you've typed, goes through each step and shows which ones **succeeded**, **failed** or were **skipped**:

1. **Pre-connect command**, if there is one, with the path of the program it ran;
2. **SSH hop 1**, **SSH hop 2** and so on, if there's a tunnel;
3. **TCP connection**;
4. **TLS**;
5. **Authentication**;
6. **Startup SQL**, if there is any, with the number of statements;
7. **Ready**.

When every step succeeds, the results start with **Connected** and the server's version, such as "Connected: PostgreSQL 17.2".

<DocsScreenshot name="test-connection" alt="Test results under the connection form: Connected, then the pre-connect command, two SSH hops, TCP connection, TLS, Authentication, Startup SQL and Ready, each with its time" caption="The connection form: Test" />

When a step fails, the steps after it are skipped, and a hint suggests what to check, such as the user name and password, or the TLS mode and CA certificate. When a server's SSH host key changed, the hint links to the known hosts. [Troubleshooting](../troubleshooting.md) has more.

## Open a connection

Click a connection's name, double-click its row, select it and press <kbd>Enter</kbd>, or click it under **Jump back in** or **This project**. A dialog shows the progress (**Running the pre-connect command…**, **Opening the SSH tunnel…**, **Connecting…**), and **Cancel** stops it. If it fails, the dialog says why: choose **Try again** or **Edit connection**.

**More than one at a time.** Each window works with one connection, and you can open as many windows as you like. Right-click a connection and choose **Connect in new window**, or press <kbd>⇧⌘N</kbd> / <kbd>Ctrl+Shift+N</kbd> for a new window. Each connection can have many tabs.

To go back to the start page, run **Close connection** from the command palette or the **Connection** menu. {brand} asks first if a tab has changes you haven't committed or an open transaction.

## Quick connect

**File → Quick connect…** takes a connection URL or the path to a SQLite file, a DuckDB database or a data file:

- A **URL** opens the connection form, filled in but not saved. Check it, then click **Save and connect**. {brand} never connects to a URL without asking.
- A **SQLite file**, a **DuckDB database** or a **data file** opens straight away. If you've saved a connection for that file, {brand} uses it; otherwise it saves a new one.

## From the command line

Run {brand}'s command with a URL or a file path, and it does the same as Quick connect. [Install](../install.md#command-line-tool) says how to put the command on your `PATH`. If {brand} is already running, the request goes to the open window. A URL always opens a filled-in form first; it never connects silently.

Opening `.sqlite`, `.sqlite3`, `.db`, `.db3`, `.duckdb` and `.ddb` files by double-clicking them in your file manager is coming with the installers. A Parquet, CSV or JSON file opens with **Open With** and {brand}, or from Quick connect.

## Export and import connection files

To share connections with a teammate or move them to another computer:

- **Export:** choose **Export connections…** from the start page's **More actions** menu for all connections, or choose **Export…** on one connection. Passwords, passphrases, startup SQL and pre-connect commands are never exported.
- **Import:** click **Import** in the start page's header, choose **Import a file…** and pick a {brand} connection file. Anything that can't be imported is listed with the reason. An import never sets startup SQL or a pre-connect command.

### From other apps

To bring connections over from TablePlus, DBeaver, Beekeeper Studio or Sequel Ace, click **Import** next to the app under **Bring your connections**, or choose **Import → Import from other apps…**. {brand} only reads the other app's files, never changes them, and nothing leaves your computer. The **Import connections** wizard has five steps: **Choose an app**, **Choose connections**, **Passwords**, **Where to put them** and **Done**.

<DocsScreenshot name="import-connections" alt="The Import connections wizard at step 2, Choose connections, listing three connections found in TablePlus, one of which can't be imported" caption="Import connections: Choose connections" />

Connections to engines {brand} doesn't support are listed but can't be selected. By default the connections go into a new group named after the app, with its folders as groups inside it. The [migration guides](./migrate/tableplus.md) say what comes across from each app.
