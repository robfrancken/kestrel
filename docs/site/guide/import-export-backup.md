<!-- verify-after-merge: WP 2.5 -->

# Import, export and backup

Move data in and out of your databases. Every transfer runs in the background as a job, with progress and a cancel button, so you can keep working while it runs.

## Jobs

The **Jobs** panel lists running and finished imports, exports, SQL files, backups and restores. For each job it shows progress, and when it's done you can reveal the file in its folder or show the job's log. A notification tells you when a job finishes, fails or is cancelled.

## Export data

Choose **Export…** from:

- a table's right-click menu in the sidebar, or the table tab's toolbar: the whole table, or only the rows that match its current filters and sort;
- the right-click menu with several tables selected: one file per table, saved into a folder;
- a query result's toolbar: the current result.

Formats:

| Format                  | Options                                                                                                                                |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| CSV and TSV             | Delimiter, quote and escape characters, header row, what to write for NULL, line endings (LF or CRLF), and a byte order mark for Excel |
| JSON                    | One array of objects, optionally pretty-printed                                                                                        |
| NDJSON                  | One JSON object per line                                                                                                               |
| SQL `INSERT` statements | Rows per `INSERT`, the table name to use, and an optional `CREATE TABLE`                                                               |

Exports stream straight to the file, so even millions of rows don't fill up memory.

## Import a CSV file

Choose **Import CSV…** from a table's right-click menu, or from a schema or database to import into a new table. The import takes five steps:

1. **File.** Pick the CSV or TSV file. {brand} detects the encoding, the delimiter and whether the first row holds column names, and estimates the number of rows. Change any of these if the guess is wrong.
2. **Preview.** Check the first rows.
3. **Target table.** Import into an existing table, or create a new one. For a new table, {brand} suggests a type for each column from the data.
4. **Columns.** Match each column in the file to a column in the table, or skip it.
5. **Options.**
   - **In one transaction:** if anything fails, nothing is imported.
   - **On a bad row:** stop and roll back, or skip the row. Skipped rows go to an `.errors.csv` file next to your CSV.
   - What to read as NULL, whether empty values count as NULL, trimming spaces, and rows per batch.

Imports go through safe mode like any other write. On a read-only connection, {brand} tells you why it can't import.

## Run a SQL file

Choose **File → Run SQL file…** to run a script of any size. {brand} reads it as it goes, so a multi-gigabyte dump is fine. The dialog sums up the statements it found, by kind, and how many are destructive. Tick **Stop at the first error** to halt on a failure; otherwise the file runs to the end and the log lists the errors.

## Back up and restore

Choose **File → Back up…** or **File → Restore…**, or right-click a database in the explorer (a schema on PostgreSQL) or a connection in the connection list, which opens it first. In the command palette, "dump" finds **Back up…** and "load dump" finds **Restore…**.

**PostgreSQL** uses `pg_dump`, `pg_restore` and `psql`. **MySQL and MariaDB** use `mysqldump` and `mysql`, or `mariadb-dump` and `mariadb`. These tools need to be installed on your computer:

- {brand} looks for them in your `PATH` and in the usual install places, such as Postgres.app, Homebrew and `C:\Program Files\PostgreSQL`.
- The dialog shows which tool it found and whether it suits your server's version. **Set path…** points {brand} at a tool it can't find, or at another version of it. You can also set the paths in [Settings](./settings.md), under **Import and export**.
- Tool versions matter:
  - `pg_dump` must be the server's major version or newer.
  - `pg_restore` must be the same major version as the server. A newer one sends settings an older server doesn't know (`pg_restore` 17 fails on PostgreSQL 14 with `unrecognized configuration parameter "transaction_timeout"`), so {brand} refuses to run it. Install the matching version, for example Homebrew's `postgresql@14`, and set its path.
  - A plain SQL backup made by a newer `pg_dump` has the same kind of settings in it. Restoring it with **stop at the first error** fails on the first one; without it, the restore skips those statements and goes on.
  - Against MySQL, `mysqldump` must be no newer than the server's major version.
- When the connection uses SSH, the tools connect through the same tunnel, and TLS settings are passed on.

Backup options depend on the database:

- **PostgreSQL:** plain SQL or a custom archive for `pg_restore`, schema only or data only, without owners or privileges, and only or except some tables.
- **MySQL and MariaDB:** a single transaction, routines, triggers and events, no data (schema only), and only or except some tables.

To restore, pick the backup file and choose whether to run it with the database's client tool or with {brand}'s own SQL file runner. You can drop existing objects first, create the database, and stop at the first error.

**SQLite** needs no extra tools: {brand} uses SQLite's online backup, which is safe while the database is in use. A restore either opens the backup as a new connection, which changes nothing, or replaces the database file after you confirm. The file can only be replaced when no connection is using it.

A restore is checked by safe mode like any other write, so it can't run on a read-only connection.

## Connections

To bring your saved connections from another app, see the guides for [TablePlus](../migrate/tableplus.md), [DBeaver](../migrate/dbeaver.md), [Beekeeper Studio](../migrate/beekeeper-studio.md) and [Sequel Ace](../migrate/sequel-ace.md). To move connections between computers, export and import {brand} connection files, as described in [Connections and SSH](./connections-and-ssh.md).
