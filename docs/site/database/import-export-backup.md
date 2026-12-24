<!-- verify-after-merge: WP 2.5 -->

# Import, export and backup

Move data in and out of your databases. Every transfer runs in the background as a job, with progress and a cancel button, so you can keep working while it runs.

## Jobs

The **Jobs** tab of the bottom panel lists running and finished imports, exports, SQL files, backups and restores. While a job runs, the status bar shows how many are running; click it to open the panel. For each job the panel shows its progress, with **Stop job** while it runs (an import in one transaction is rolled back, so nothing it wrote stays; otherwise what the job has already written stays), **Reveal in folder** for the file it wrote, and **Show log** when it failed. **Clear finished** empties the list.

<DocsScreenshot name="jobs" alt="The Jobs tab of the bottom panel under the orders table: a backup to /Users/me/backups/shop.sql and an export to /Users/me/exports/orders.csv, both Succeeded, with Reveal in folder and Clear finished" caption="The Jobs panel" />

When a job finishes, fails or is cancelled, {brand} tells you, with **Reveal in folder** for a file it wrote. Long jobs such as backups and restores are also listed under **Notifications** in the sidebar (see [Notifications](../guide/window.md#notifications)).

## Export data

Choose **Export…** from:

- a table's right-click menu in the sidebar: the whole table;
- the table tab's toolbar: the rows that match the tab's filters, in its sort order;
- the right-click menu with several tables selected, **Export selected tables…**: one file per table, saved into a folder;
- a query result's bar: the current result;
- **Query → Export results…** in a query tab: the selection, or the statement at the cursor, run straight into the file, so the result is never loaded into the tab.

**Export data** names what it exports, such as "Table public.orders, Sorted by ordered_at DESC". Choose a **Format** and its options, where to **Save to** (type a path, or **Browse…**), then click **Export**.

<DocsScreenshot name="export" alt="Export data for the table public.orders sorted by ordered_at DESC: Format CSV, Delimiter, Line endings, Quote, Escape, NULL as, Header row, Byte order mark (for Excel), Save to with Browse…, Cancel and Export" caption="Export data" light-only />

| Format                       | Options                                                                                                                                               |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| CSV and TSV                  | **Delimiter**, **Quote** and **Escape** characters, **Header row**, **NULL as**, **Line endings** (LF or CRLF), and a **Byte order mark (for Excel)** |
| JSON (array)                 | One array of objects; **Pretty-print** spreads it over several lines                                                                                  |
| NDJSON (one object per line) | One JSON object per line, with no options                                                                                                             |
| SQL INSERT statements        | **Rows per INSERT**, the **Table name** to use, and **Include CREATE TABLE**                                                                          |

Exports stream straight to the file, so even millions of rows don't fill up memory.

## Import a CSV file

Choose **Import CSV…** from a table's right-click menu to import into that table, or run **Import CSV…** from the command palette to import into any table or a new one. The import opens as a page in its own tab, in three steps: **Choose the file**, **Match the columns**, and **Check and import**. Nothing is written until the last one. Each step that's done is summed up at the top, such as the file's name and its number of rows.

1. **File.** Pick the CSV or TSV file.
2. **Preview.** {brand} detects the **Encoding**, the **Delimiter** and whether the **First row** holds column names, and estimates the number of rows. Check the first rows, and change any of these if the guess is wrong.
3. **Target table.** Import into an **Existing table**, or create a **New table**. For a new table, {brand} suggests a name, type and nullability for each column from the data, and you can change them.
4. **Columns.** Match each column in the file to a column in the table, or **Skip** it. Columns with the same name match on their own.
5. **Options.**
   - **In one transaction:** if anything fails, nothing is imported. ClickHouse has no transactions, so it isn't offered there: an import can't be undone as a whole.
   - **On a bad row:** **Stop and undo the whole import** (with **In one transaction** on; with it off, **Stop (rows already imported stay)**), or **Skip the row**. Skipped rows are written to an `.errors.csv` file next to your CSV.
   - **Rows per batch**, what to read as NULL (**NULL as**), **Empty as NULL** and **Trim spaces**.

<DocsScreenshot name="import-csv" alt="The Import page, on Choose the file: Encoding, Delimiter and First row set to Detect, the line Detected UTF-8, Comma (,), first row: Column names · about 1,200 rows, and the first rows of the file, with Cancel, Back and Next: match the columns" caption="Import CSV: the preview" light-only />

**Import** then shows **Review the import**: the statements it sends, and the batch size. Imports go through safe mode like any other write, so on production you confirm them too. On a read-only connection, {brand} tells you why it can't import.

## Run a SQL file

Choose **File → Run SQL file…** to run a script of any size. {brand} reads it as it goes, so a multi-gigabyte dump is fine. Tick **Stop at the first error** to halt on a failure; otherwise the file runs to the end and the job's log lists the errors. The file must be UTF-8: if it holds a byte that isn't, nothing runs, and the error names the line to fix (or save the file as UTF-8 and run it again).

When safe mode asks you to confirm, nothing runs until you do: the confirmation lists the statements, and the dialog sums them up by kind (`READ`, `WRITE`, `DDL` and so on) and says how many are destructive. To edit a smaller file instead, open it in a query tab: see [SQL files](./sql-files.md).

## Back up and restore

Choose **File → Back up…** or **File → Restore…**, or right-click a database in the explorer (a schema on PostgreSQL) or a connection on the start page, which opens it first. In the command palette, "dump" finds **Back up…** and "load dump" finds **Restore…**.

**PostgreSQL** uses `pg_dump`, `pg_restore` and `psql`. **MySQL and MariaDB** use `mysqldump` and `mysql`, or `mariadb-dump` and `mariadb`. These tools need to be installed on your computer:

- {brand} looks for them in your `PATH` and in the usual install places, such as Postgres.app, Homebrew and `C:\Program Files\PostgreSQL`.
- The dialog lists the tools it found, with their versions, marks the one it will use (**Used**), and says when one is **Not found** or **Doesn't suit this server**. **Set path…** points {brand} at a tool it can't find, or at another version of it. You can also set the paths in [Settings → Import and export](../guide/settings.md#import-and-export).
- Tool versions matter:
  - `pg_dump` must be the server's major version or newer.
  - `pg_restore` must be the same major version as the server. A newer one sends settings an older server doesn't know (`pg_restore` 17 fails on PostgreSQL 14 with `unrecognized configuration parameter "transaction_timeout"`), so {brand} refuses to run it. Install the matching version, for example Homebrew's `postgresql@14`, and set its path.
  - A plain SQL backup made by a newer `pg_dump` has the same kind of settings in it. Restoring it with **Stop at the first error** fails on the first one; without it, the restore skips those statements and goes on.
  - Against MySQL, `mysqldump` must be no newer than the server's major version.
- When the connection uses SSH, the tools connect through the same tunnel, and TLS settings are passed on.

**Back up database** names the connection and database it backs up. Its options depend on the database:

- **PostgreSQL:** **Format**, **Plain SQL** or **Custom archive (pg_restore)**; **Schema only**, **Data only**, **No owner** and **No privileges**; and **Only these tables** or **Leave out these tables**.
- **MySQL and MariaDB:** **Single transaction**, **Routines**, **Triggers** and **Events**, **No data (schema only)**, and **Only these tables** or **Leave out these tables**.

<DocsScreenshot name="backup" alt="Back up database on prod-eu, database shop: pg_dump, pg_restore and psql found at version 17.2 with pg_dump marked Used and Set path… for each, Format Custom archive (pg_restore), the schema, data, owner and privileges options, the table lists, and Save to /Users/me/backups/shop.dump" caption="Back up database" light-only />

To restore, **Restore backup** asks for the **Backup file** and sums up what will happen ("Restores shop.dump into prod-eu, database shop."). A plain SQL backup can **Run with** the database's client tool (**With _tool_**, which needs it installed) or {brand}'s own SQL file runner (**With {brand}**). You can **Delete existing tables and data in _database_ first** (custom-format `.dump` backups only), **Create database _database_ first** (only when it doesn't exist yet: the restore fails if it does), and **Stop at the first error**. The delete and create options don't apply to {brand}'s own runner.

**SQLite** needs no extra tools: {brand} uses SQLite's online backup, which is safe while the database is in use. A restore either opens the backup as a new connection, which changes nothing, or replaces the database file after you confirm. If the connection is open, {brand} closes it while the file is replaced (open transactions are rolled back) and opens it again afterwards; if the file is still in use, it says so and offers to open the backup as a new connection instead.

A restore is checked by safe mode like any other write, so it can't run on a read-only connection.

## Connections

To bring your saved connections from another app, see the guides for [TablePlus](./migrate/tableplus.md), [DBeaver](./migrate/dbeaver.md), [Beekeeper Studio](./migrate/beekeeper-studio.md) and [Sequel Ace](./migrate/sequel-ace.md). To move connections between computers, export and import {brand} connection files, as described in [Export and import connection files](./connections.md#export-and-import-connection-files).
