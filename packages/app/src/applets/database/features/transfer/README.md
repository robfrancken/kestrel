# transfer

Export, CSV import, SQL files, backup and restore for the database applet, and the jobs they run (WP 2.5 item 6: XFER-1–4, the UI side of SAFE-3). The core does the work (WP 2.5a). This feature collects the user's choices, asks for confirmation through `executionConfirm` and shows the jobs.

## Commands

| Command               | Args                                           | What it does                                                    |
| --------------------- | ---------------------------------------------- | --------------------------------------------------------------- |
| `transfer.export`     | `{ source: ExportSource }` or `{ resultId }`   | Opens the export dialog (not in the palette: it needs a source) |
| `transfer.importCsv`  | `{ ref?: ObjectRef }`                          | Opens the CSV import wizard, on `ref` as the existing table     |
| `transfer.runSqlFile` | `{ connectionId?: string }`                    | Opens the run-SQL-file dialog                                   |
| `transfer.backup`     | `{ connectionId?: string, database?: string }` | Opens the backup dialog                                         |
| `transfer.restore`    | `{ connectionId?: string, database?: string }` | Opens the restore dialog                                        |

Without a `connectionId`, a command uses the active connection. Back up… and Restore… open a `connectionId` that isn't the window's connection first, through `connections.open`, and show no dialog when that fails or is cancelled. They have no `when`, so the connection list can run them while no connection is open; from the palette with none open, they say how to pick one. A `database` (an explorer node's) replaces the connection's current database. The palette also finds them by their `keywords` ("dump", "pg_dump", "export database"; "load dump", "import dump").

## Menus, panel, status bar and settings

- **`objectContext`:** "Export…" on tables, views, materialized views, foreign tables and partitions; "Import CSV…" on tables. While several objects are selected in the explorer (`target.refs`), "Export selected tables…" exports them all (a `tables` source, one file each into a directory) when every one has rows.
- **`tableToolbar`:** "Export…" for the toolbar's table (`target.ref`). The menu context doesn't carry the table tab's filters and sort, so this exports the whole table. A table browser that wants its filtered view exported calls `transfer.export` with a full `table` source itself.
- **`resultToolbar`:** "Export…" on every result toolbar, whether or not a cell is selected. The result comes from `target.resultId` when the toolbar names it, else from the `resultId` the query tab's toolbar adds to the command args. A query tab's target names the result its grid shows, so a sorted or filtered result exports as it is shown. When the target says `committed` (commits are laid over the query result, whose stored rows are from before them), the dialog warns that the export leaves out the changes saved since the query ran.
- **`objectContext` (database and schema nodes):** "Back up…" and "Restore…" on a database node, and on a schema node on Postgres, for that node's database. The dialogs take no schema, so a schema node backs up or restores its whole database.
- **`connectionContext`:** "Back up…" and "Restore…" on a connection list row, which opens the connection first.
- **`app.file`:** "Run SQL file…", "Back up…" and "Restore…", while a connection is open.
- **`jobs` bottom panel:** running and finished jobs with progress, Cancel (`jobs.cancel`), "Reveal in folder" for an output, and the error log of a failed job.
- **`transfer.jobs` status bar item:** how many jobs are running. Click it to open the panel. It's hidden while nothing runs.
- **Toasts** when a job finishes: success (with "Reveal in folder"), error or cancelled.
- **Settings section "Import and export":** `transfer.toolPaths`, rendered by the settings feature from the schema.

## Behaviour

- **Dialogs** live in an empty status bar item (`transfer.overlay`). The shell has no other place for a feature's dialogs, and transfer always works on an open connection, so the workspace and its status bar are showing.
- **Export:** the dialog shows a source summary (table with its active filter count and sort, several tables, the start of a query, or a result) and the options for each format:
  - CSV/TSV: delimiter, quote, escape, header, NULL text, line endings and BOM;
  - JSON: pretty-printing;
  - SQL: rows per INSERT, CREATE TABLE and table name.

  Only the chosen format's options are sent. Save to uses the save dialog, or a folder for several tables. In browser mode, where there are no native dialogs, you type the path.

- **CSV import:** the wizard goes file → preview → target → mapping → options.
  - **Preview:** encoding, delimiter and header, each detected or overridden, and the first 20 rows.
  - **Target:** an existing table, or a new table whose inferred definition (names, types, nullability) you can edit.
  - **Mapping:** matches column names, ignoring case. Unmapped columns are skipped, and are left out of a new table.
  - **Options:** rows per batch, transaction, abort or skip on a bad row, NULL text, empty as NULL, trim.
- **Write paths** (import, SQL file, restore) call the core without a token first. When the core returns `ConfirmationRequired`, `executionConfirm` asks, and only a "yes" sends the token. `READ_ONLY_VIOLATION` shows an explanation of what to change. The SQL-file dialog shows the statement counts by kind, and how many are destructive, while the confirmation is open.
- **Backup and restore:** the dialogs list the tools from `transfer.tools`. "Set path…" uses the open dialog, or a prompt in browser mode, then writes `transfer.toolPaths` and asks the core again. If the tool the job needs is missing, or too old for the server, the dialog says so and Start stays disabled.
  - Backup options depend on the engine. Postgres: plain or custom format, schema only, data only, no owner, no privileges, include and exclude tables. MySQL/MariaDB: single transaction, routines, triggers, events, no data, include and exclude tables. SQLite needs only a file.
  - Restore shows a summary that names the target and the file. Postgres offers clean, create and stop-on-error. A plain `.sql` dump can run with the client tool or with the built-in SQL-file runner (`transfer.runSqlFile`).
  - For SQLite, restore opens the backup as a new connection (`connections.quickConnect`), or replaces the file after a destructive confirmation. The core replaces a file only while no session uses it, so an open connection is closed first (the confirmation says so) and reopened when the job finishes, fails or never starts; if the core still refuses, the dialog explains why and offers to open the backup instead.
- **Jobs:** `jobs.list` loads when the feature starts and again whenever a dialog starts a job. `job.progress` and `job.finished` keep the list current. An event for a job the window hasn't listed yet reloads the list first. Finished jobs stay listed (the last 50) until "Clear finished".

## Tests

```bash
pnpm vitest run --project app src/applets/database/features/transfer   # unit and component tests
pnpm --filter @suite/app test:web                                       # browser flows: test/browser/transfer.spec.ts
```

The browser flow runs export, import, SQL file, backup and restore on the mock using only the keyboard. It saves light and dark screenshots of the export, import preview, backup and jobs views to `test-results/`.
