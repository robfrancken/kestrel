# query

The SQL workspace (WP 2.3a): query tabs whose drafts survive reloads and core restarts, running a statement, a
selection or everything with streamed per-statement results and Messages, cancel, explain, format, error markers,
session and transaction awareness, local sort and filter, the editor's schema provider, and the menus.

History, saved queries and the console log are WP 2.3b's features; they cooperate with this one only through the
command ids below.

## Commands

| Command                                                                                                     | Args                                                                                                          | Shortcut (macOS / others)                                                                                          |
| ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `query.newTab`                                                                                              | `{ sql?, connectionId?, run?, database?, plan? }`                                                             | ⌘T / Ctrl+T                                                                                                        |
| `query.run`                                                                                                 | `{ tabId? }`: selection, or statement                                                                         | ⌘↩ / Ctrl+Enter                                                                                                    |
| `query.runAll`                                                                                              | `{ tabId? }`                                                                                                  | ⇧⌘↩ / Ctrl+Shift+Enter                                                                                             |
| `query.cancel`                                                                                              | `{ tabId? }` (while running)                                                                                  | ⌘. / Ctrl+.                                                                                                        |
| `query.explainVisual`                                                                                       | `{ tabId?, analyze? }`: the visual plan (WP 5.9) of the selection or statement                                | ⌥⌘E / Ctrl+Alt+E                                                                                                   |
| `query.explain`                                                                                             | `{ tabId? }`: "Explain as text", runs with `explain`                                                          | —                                                                                                                  |
| `query.showResultView`                                                                                      | `{ view, tabId?, resultId? }`: opens a result view another feature contributes (WP 5.15); not in the palette  | —                                                                                                                  |
| `query.format`                                                                                              | `{ tabId? }`                                                                                                  | ⌥⇧F / Shift+Alt+F                                                                                                  |
| `query.export`                                                                                              | `{ tabId? }`: the selection, else the statement at the cursor, as a `query` export source (`transfer.export`) | —                                                                                                                  |
| `query.toggleComment`, `query.find`, `query.replace`, `query.addNextOccurrence`, `query.undo`, `query.redo` | `{ tabId? }`: runs the editor's own command on the tab's editor                                               | the editor-internal keys (spec 03 §7.2); `editorKey`, so the editor handles the key and the native menu shows none |
| `query.save`                                                                                                | `{ tabId?, name? }`                                                                                           | ⌘S / Ctrl+S (query tabs)                                                                                           |
| `query.commitEdits`                                                                                         | `{ tabId? }`: opens the review of the tab's pending result edits (the active result first)                    | ⌘S / Ctrl+S, while result edits are pending (registered before `query.save`, so it wins)                           |
| `query.pasteAsNewRows`                                                                                      | `{ tabId?, resultId? }`: the paste-as-new-rows preview for the active (or given) result                       | ⇧⌘V / Ctrl+Shift+V, with an editable result's grid focused                                                         |
| `query.saveAs`                                                                                              | `{ tabId?, name? }`                                                                                           | —                                                                                                                  |
| `query.openSaved`                                                                                           | `{ savedQueryId }`                                                                                            | —                                                                                                                  |
| `query.openHistoryEntry`                                                                                    | `{ historyId }`                                                                                               | —                                                                                                                  |
| `query.renameTab`                                                                                           | `{ tabId?, title? }` (prompts without)                                                                        | —                                                                                                                  |
| `query.openFile`                                                                                            | `{ path? }`: the native open dialog (several files) in the default folder, or a prompt in a browser           | ⌘O / Ctrl+O                                                                                                        |
| `query.openRecentFile`                                                                                      | —                                                                                                             | —                                                                                                                  |
| `query.saveFileAs`                                                                                          | `{ tabId?, path? }`: the native save dialog, or a prompt in a browser                                         | ⇧⌘S / Ctrl+Shift+S                                                                                                 |
| `query.revealFile`, `query.copyFilePath`, `query.revertFile`                                                | `{ tabId? }`                                                                                                  | —                                                                                                                  |

Every command is in the `app.query` menu, except paste as new rows, find, replace and add next occurrence (in `app.edit`), the SQL file commands (in `app.file`; reveal, copy path and revert also in the tab's context menu) and undo and redo (the native Edit menu's roles). `objectContext` gets "New query" (`SELECT * FROM <qualified> LIMIT 100`,
quoted with `@suite/sql-tools`) and "Open in new query tab" (the same, run at once) for tables and views.

`query.save` writes a file tab's file (`files/`, database 1.x §6). It updates the saved query a tab was opened from. Otherwise it hands over to `savedQueries.saveDialog
{ sql, connectionId, tabId, savedQueryId? }` when WP 2.3b registers it, and else asks for a name and saves the query
for the current connection. Without args, `query.openSaved` and `query.openHistoryEntry` run `savedQueries.show` and
`history.show` when they exist.

## How it works

- **Tabs and drafts.** Each tab has a controller (`composables/tab-controller.ts`) that outlives its component, so
  runs and results carry on while another tab is on screen. Text, cursor and selection go to `drafts.save` 300 ms
  after the last change; a failed save (core restarting) is retried until it lands. A closed tab's text stays in its
  payload so "Reopen closed tab" brings it back. The split size and orientation live in the tab payload.
- **Running.** Every run is `query.run` on the tab's session (`tab:<id>`) with `sql` and `sqlOffset`. A
  `ConfirmationRequired` goes to the `executionConfirm` service and is retried with its token only if confirmed.
  `READ_ONLY_VIOLATION` and other failures show under the results with an explanation.
- **Results.** `query.*` events reduce into one run state (`composables/run-events.ts`): a message per statement and a
  read-only `<DataGrid>` per row-returning statement over `createResultRowSource`. A new run closes the previous
  results (`results.close`) except pinned ones; closing the tab closes all of them and the session. Sort and the quick
  filter call `results.view` once the result is complete and are disabled while it streams. Copy goes through
  `results.copy`; the selected row goes to the `activeRow` service. `resultToolbar` contributions get
  `{ ...args, resultId }` (the query's result), and their target says `committed` once commits are laid over the
  result. The target's `resultId` is the result the grid shows: the sorted or filtered view when there is one.
- **Editing results (WP 3.1).** The core marks a result editable when every column comes from one table, that
  table's key is among the columns and the connection isn't read-only (`ResultInfo.editable`), and otherwise says
  why (`notEditableReason`). `editing/use-result-editing.ts` keeps one controller per result: once the result is
  complete, the grid's edits, inserts, deletes, paste and the row detail panel's `setValue` go into a
  `shared/edits` store keyed `result:<resultId>`. Result columns map to table columns through `source.column`, so
  aliases edit their column; `EditableInfo.keyColumns` (result names) become table names the same way. The header
  bar shows the edit bar (add row, delete, pending badge, review & commit, discard) or a lock with the reason
  (`NotEditableHint`, "editable when complete" while streaming, "read-only connection" once `safety.level` is
  `readOnly`, "transaction open" while the tab's own transaction is). `edits.commit` runs on the connection's
  `browse` session, so a save during the tab's transaction would land outside it, or wait on its lock on SQLite
  (hunt 8 D1): editing is off until the transaction ends, and edits staged before it opened are kept, but not
  saved, until then. Review and commit are `shared/edits`' (`edits.preview` → `edits.commit` with the preview's token,
  `executionConfirm` first when the name must be typed). After a commit the returned rows are laid over the result
  (`editing/patched-source.ts`: updated rows replaced, deleted rows hidden, inserted rows appended), since the core's
  stored result never changes; sort and filter are locked while edits are pending or committed rows are shown. The
  returned rows are windowed, so large values stay previews. Reads of the stored result go through the patched
  source: the active row's `stored` names the shown view's result and the row that holds the shown values (null for
  an updated or inserted row, which row detail then doesn't load or save), and Copy maps its ranges the same way,
  refusing a range with an updated or inserted row ("run the query again"). A
  new run that would close a result with pending edits, and closing the tab, ask to commit, discard or cancel
  (`editing/pending.ts`, `PendingEditsDialog`). Copy as SQL INSERT names the result's table when every column comes
  from one.
- **Bulk edit and paste as new rows (database 1.x §4.1, DATA-14, DATA-15).** With two or more rows selected in an
  editable result, the active row also publishes `bulk` (`createBulkLoader` from `shared/edits`, after fetching
  rows the grid hasn't loaded), so row detail edits them together; the result's table structure feeds the unique
  check, and columns map through `EditColumn.name`, so an aliased key column is still blocked. The grid's context
  menu has **Edit N rows…** (runs `rowDetail.show`; hidden without it) and **Paste as new rows…**, and only for an
  editable result. `query.pasteAsNewRows` (⇧⌘V / Ctrl+Shift+V with the result's grid focused and editable; also in
  Edit in query tabs) reads the clipboard and opens the shared `PasteRowsDialog`; Add stages the rows as inserts in
  one undo step. Focusing a result's grid reports `focus: 'grid'` and `grid.editable` (`ResultTab.vue`).
- **Query parameters (WP 5.13, PARAM-3, PARAM-4).** Before every run whose text has parameters (`findParameters` with
  `query.parameterStyles`), the values dialog (`params/components/ParamsDialog.vue`) asks for them: one row per key,
  prefilled, typed (Auto, Text, Number, Boolean, JSON) with NULL. Run sends them as `query.run`'s `params`, and to the
  confirmation, whose token covers them. Values are remembered per tab (`QueryTabPayload.params`) and per connection
  (uiState `query.params:<connectionId>`, shared by the window's tabs, `params/memory.ts`); a secret-looking name, or a
  value over 4096 characters, stays in memory only. A history entry's values, and a hand-off's bindings for exactly
  its bare `?`, prefill the dialog (`params/seed.ts`); nothing runs on arrival. Visual explain of a statement with
  parameters shows a toast instead (`explain.plan` takes none). Settings → Query parameters turns styles on and off.
- **Errors.** Errors with a position become editor markers that clear when their region is edited; "Jump to error"
  reveals the spot.
- **Result views (WP 5.15).** Other features contribute views of a result through `resultViews` (`FeatureDefinition`); the
  tab shows each open one as a sub-tab after the results and before Plan and Messages (`view:<id>`), and passes it a
  `ResultViewHost` (`composables/result-views.ts`): the tab's results as the grids show them (sorted or filtered, live
  completeness and row count), the result its toolbar opened it from, the tab's saved query, and its own state, which
  the tab keeps in the payload's `resultViews` (at most 16 KiB of JSON per view). A restored payload is read
  defensively, own view-id keys only, and the record is rebuilt on every write, never merged. Views no feature
  registers any more are dropped when the tab mounts. `query.showResultView` opens one; neither feature imports the
  other.
- **Visual EXPLAIN (WP 5.9).** `query.explainVisual` (⌥⌘E, Explain in the header's ··· menu, a hand-off's Show plan) sends
  `explain.plan` for one statement on the tab's session (`plan/flow.ts`), and the Plan sub-tab after the results shows
  it: a virtualised treegrid of steps with their rows, loops, time, cost and share, or a flame graph (`plan/flame.ts`,
  an SVG drawn from the template, widths by time or cost); the core's highlights as pills; the selected step's
  details; the engine's raw text; statistics per step type and per table (`plan/stats.ts`); Copy; and Export as JSON,
  or the flame graph as SVG or PNG (`plan/image.ts`: every label XML-escaped, no script or external reference),
  through `explain.export` to a path from the save dialog. It plans only; "Run with ANALYZE" in the plan's toolbar asks the core to run the shown statement,
  which it confirms through `executionConfirm` with a note (the core rolls it back). Nothing remembers ANALYZE. A run
  and a plan share the tab's `running`, and `query.cancel` cancels either. Without the driver feature `explainPlan`,
  the text EXPLAIN runs instead. The plan isn't saved with the workspace; closing the tab aborts it. Settings → Query
  plans holds `explain.layout`, `explain.widthBy` and `explain.estimateMissFactor`.
- **Header (UI-4b, board NebQuery).** The tab's name; where it runs and what its safe-mode level asks first, in
  words; "Run ⌘↵" as the main button, with Cancel beside it while a run goes; Run all, Explain, the AI actions,
  Format and Save in the ··· menu. The results start with a status line: the live count while a run streams, then
  "3 rows in 34 ms" for one result, or how the run ended.
- **Sessions.** The toolbar under the header shows the session's database, schema (both switchable through
  `sessions.configure`) and transaction state from `session.state`. Closing a tab with an open transaction asks Commit / Roll back / Keep open
  when `query.confirmCloseWithTransaction` is on.
- **Autocomplete.** `composables/schema-provider.ts` serves `schema.completion` for the session's scope, cached per
  connection and scope for the window and dropped on `schema.invalidated`; columns come from `schema.table`.
- **Vim mode (WP 10.3, SQL-16).** `editor.keyBindings` (Settings → Editor) passes `keyBindings` to the tab's editor,
  which switches live. While it's `vim`, `composables/reserved-keys.ts` passes the chords the app keeps
  (`reservedKeys`): those of every enabled command that isn't one of the editor's own keys, after
  `keymap.overrides`, with Ctrl, Cmd or Alt, or a function key. Unbinding a command in Settings gives its chord to
  Vim. `ex-command` maps `:w` to `query.save`, `:q` to `app.closeTab` (with the usual close prompts), and `:wq` and
  `:x` to a save, then a close only when `query.save` resolved to the saved query: a failed or cancelled save, or an
  untitled tab handed to the saved-queries dialog, stays open. Other editors (read-only viewers, dialogs) never get
  Vim.

## SQL files (database 1.x §6, SQL-17)

A query tab has at most one backing: a saved query (`payload.savedQueryId`) or a file (`payload.file`: path, the
disk version it last read or wrote, a 64-bit `baseline` hash of that text, encoding, line endings and `modified`).
The core reads and writes the files (`sqlFiles.*`); the renderer never touches the file system, and paths come only
from the native dialogs, the recent list and restored tabs (a prompt in a browser).

- `files/backing.ts`: one tab's file. `modified` compares the text with the disk's; saves send `expect` (the version
  read, `'new'` once the file is gone, `'any'` after Keep my version or Overwrite) and never replace a newer version
  without the user choosing to. A clean tab reloads on an outside change (one undoable step); a modified one gets a
  banner (`components/FileBanner.vue`).
- `files/restore.ts`: the restore table for a tab coming back from a restart or Reopen closed tab, its draft against
  the disk. Quitting never asks: the draft holds the text, and the tab type's `restoreAlways` brings modified file tabs
  back even with `startup.restoreTabs` off (then a toast offers to open their connection).
- `files/checks.ts`: `sqlFiles.stat` for every file tab on window focus (100 paths per call), and for a file tab when
  it becomes active.
- `files/close.ts`: closing a modified file tab asks Save, Don't save or Cancel (`components/SaveChangesDialog.vue`)
  before the pending-edits and transaction questions; Cancel stops a bulk close.
- `files/commands.ts`, `files/recent.ts`, `files/default-folder.ts`: the commands, recent files (20, in uiState
  `query.recentFiles`) and the dialogs' default folder (the tab's folder, the Project's last folder, its root, the last
  folder; uiState `query.lastFolder[:<projectId>]`).

## Layout

| Path                             | What                                                                                              |
| -------------------------------- | ------------------------------------------------------------------------------------------------- |
| `feature.ts`                     | Tab type, commands, menus, the close dialog's host                                                |
| `stores/query-tabs.ts`           | The window's tab controllers, keyed by tab id                                                     |
| `composables/tab-controller.ts`  | One tab: text, cursor, session, runs, markers                                                     |
| `composables/drafts.ts`          | Draft autosave with retry                                                                         |
| `composables/run.ts`             | The run flow: gate confirmation, cancel, pinning, closing results                                 |
| `composables/run-events.ts`      | `query.*` events → run state; result titles                                                       |
| `composables/result-view.ts`     | Local sort and filter through `results.view`                                                      |
| `composables/session.ts`         | The tab's session                                                                                 |
| `composables/error-markers.ts`   | Markers from error positions; clearing on edit                                                    |
| `composables/schema-provider.ts` | The editor's schema provider                                                                      |
| `composables/entry-points.ts`    | Save, open saved query, open history entry, object SQL                                            |
| `composables/format.ts`          | `formatSql` with the dialect and `editor.formatKeywordCase`                                       |
| `composables/editor-keys.ts`     | The editor's own keys as commands, and the overrides handed to the editor                         |
| `composables/reserved-keys.ts`   | Vim mode: the chords the app keeps while the editor has focus                                     |
| `components/`                    | `QueryTab`, `QueryHeader`, `Toolbar`, `ResultsArea`, `ResultTab`, `MessagesTab`, the close dialog |
| `files/`                         | SQL files on disk (database 1.x §6): see below                                                    |
| `editing/`                       | Editable results (WP 3.1): the controller, patched rows, edit bar, hints, prompts                 |
| `plan/`                          | Visual EXPLAIN (WP 5.9): flow, model, flame layout, statistics, export, Plan tab                  |

## Tests

`__tests__/` runs the real app on the mock core in happy-dom (`pnpm vitest run --project app`).
`packages/app/test/browser/query.spec.ts` runs the flows in Chromium (`pnpm --filter @suite/app test:web`):
streaming 1,000,000 rows with a live count and cancel (measurements in `test-results/query/streaming.json`), run
modes, the prod-eu confirmation, read-only rejection, drafts after reload, the transaction close prompt and a
keyboard-only walkthrough, with light and dark screenshots in `test-results/`. `packages/app/test/browser/explain.spec.ts`
covers the Plan sub-tab the same way.
