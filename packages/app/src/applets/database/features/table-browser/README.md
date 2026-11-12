# Table browser (`table-browser`)

WP 2.2: DATA-2, DATA-3, DATA-4, DATA-5, DATA-6, DATA-7, DATA-9, DATA-11, SAFE-5. The `table` tab: server-side
paging, sorting and filters over any table, view or materialized view, and TablePlus-style editing, with changes
staged (`shared/edits`), reviewed as exact SQL and committed in one transaction.

## The tab

- **Header (UI-4b, board NebTable):** the table's name; one line of status in words, its rows in the database and how
  many changes aren't saved yet; "Review N changes" as the main button, with "Undo changes" beside it, once there
  are changes. The ··· menu holds "Fix this through the app", every feature's `tableToolbar` items (`target: { ref,
  connectionId, tabId }`) and Structure (`structure.open`, hidden when missing).
- **Toolbar:** refresh, filters, columns (show, hide, pin, reset), add row, duplicate, delete.
- **Paging:** `table.page` with `grid.pageSize` (default 1,000; the tab's own size in its payload), first,
  previous, next, last, jump and a page-size list. The grid reads the page through `createResultRowSource`; the
  previous page's result is closed when the page changes.
- **Counts:** an estimate first (`table.count`), "Count exactly" on demand. A short page gives the exact total; a
  full page where the estimate ends asks for an exact count to know whether more pages follow.
- **Status line:** rows shown, the count, elapsed time and the SQL `table.page` reported (hover shows it, click
  copies it).
- **Sorting:** header clicks (Shift for more columns) re-query with `sort`.
- **Filters** (spec 02 §2.6): nested AND/OR groups, an enable checkbox per condition, operators valid for the
  column kind with a value input for the kind, raw SQL conditions, a condition's own Apply, Apply all, Enter
  applies, "Show SQL" (`table.sql`). Quick filters from a cell's menu (= value, ≠ value, is NULL) and from the
  header's filter button. Applied filters live in the tab payload.
- **Columns:** resize and reorder in the header, hide, show and pin in the columns menu; saved per table in
  `uiState` under `tableBrowser.columns:<conn>:<db>.<schema>.<table>`. The grid has no prop for a column order, so
  it gets a view of the page's source with columns and rows in the user's order.

## Editing

- `table.key` decides: without key columns the grid is read-only and a banner says why; views are read-only; at
  the `readOnly` safe-mode level editing is disabled and the buttons say why in their tooltip.
- Grid events (`edit`, `set-null`, `insert-row`, `delete-rows`, `paste`) go into the tab's staged-edit store; Mod+Z
  and Mod+Shift+Z (Ctrl+Y off macOS) undo and redo while the grid has focus.
- "Review N changes" (Mod+S) previews with `edits.preview` and lists each change in words ("10482 status paid →
  shipped", `describeChanges`), with the exact SQL behind "Show the SQL that runs"; saving commits with the preview's
  token (`executionConfirm` first when the connection name must be typed); after a commit the page reloads.
- Closing the tab, or changing page, sort or filters, with staged changes asks: Review changes, Undo changes, or
  Cancel.
- The active row is published to the `activeRow` service (the row detail panel edits it through `setValue`).
- **Foreign keys:** `follow-fk` opens the referenced table in a new tab filtered with `eq` on every column of the
  key (`referencedRowTarget` from `shared/foreign-keys`, so a MySQL key into another database opens that
  database's table).
- **Foreign-key picker** (database 1.x §3.1, DATA-12; `composables/fk.ts`): once the structure is in, each foreign
  key's referenced table (`schema.table`) and saved display column (`uiState`
  `tableBrowser.fkDisplay:<conn>:<db>.<schema>.<table>`) load in the background and become a lookup
  (`createForeignKeyLookup`). A column whose narrowest key is loaded and has no generated column gets the picker as
  the grid's `editor-<column key>` slot (`FkCellEditor.vue`): a pick stages every column of the key through
  `editMany`, one undo step; typed text commits like the plain editor. Lookups are `table.page` reads, so they are
  gated and in the console log; nothing is written before review.
- **Referenced by** (DATA-13): the cell and gutter menu has **Referenced by ▸**, one item per foreign key that points
  at this table (`orders · customer_id`, the constraint as tooltip; at most 50, then **All in Structure…**). It opens
  the referencing table in a new tab filtered to the rows that point at the selected rows (their original values,
  whatever is staged): `eq` for one row, `in` or an OR of AND groups for up to 1,000. For new rows, NULL referenced
  values or more than 1,000 rows the submenu holds one disabled item that says why. `tableBrowser.showReferencedBy`
  lists the same choices in a dialog.
- **Active row:** besides `setValue`, it publishes `setValues` (one undo step), `foreignKeyLookup` (the picker's
  lookup, null for other columns) and `referencedBy` (the row's `RowReference`s, with Count on request; none when
  several rows are selected).
- **Bulk edit** (database 1.x §4.1, DATA-14): with two or more rows selected in an editable table, the active row
  also publishes `bulk` (`createActiveRowBulk` from `shared/edits`), after fetching any selected rows the grid hasn't
  loaded. Row detail then edits the rows together: one `UPDATE … WHERE <key>` per row, one undo step; the primary
  key and single-column unique keys and indexes are blocked; rows marked for deletion are left out. **Edit N rows…**
  in the cell and gutter menu runs `rowDetail.show` (hidden when row detail isn't installed). A read-only table
  publishes no `bulk`.
- **Paste as new rows** (DATA-15): `tableBrowser.pasteAsNewRows` (⇧⌘V / Ctrl+Shift+V with the grid focused and
  editable), or **Paste as new rows…** in the cell, gutter and empty-space menu, reads the clipboard and opens the
  shared `PasteRowsDialog` over the visible columns (`PasteRowsHost.vue`); Add stages the rows as inserts, one undo
  step. Mod+V still pastes over cells.
- **Copy:** the grid's `copy` events call `results.copy` in the chosen format (the table name for SQL `INSERT`) and
  write the text to the clipboard.

## Commands

| Command                         | Key                | Notes                                                |
| ------------------------------- | ------------------ | ---------------------------------------------------- |
| `tableBrowser.open`             | —                  | `{ ref, filters?, newTab? }`; reuses the table's tab |
| `tableBrowser.commit`           | ⌘S / Ctrl+S        | Opens the review when changes are staged             |
| `tableBrowser.refresh`          | ⌘R / Ctrl+R, F5    | F5 is `tableBrowser.refreshF5` (one chord each)      |
| `tableBrowser.toggleFilters`    | ⌘F / Ctrl+F        | Not while an editor has focus                        |
| `tableBrowser.addRow`           | ⌘I / Ctrl+I        |                                                      |
| `tableBrowser.discard`          | —                  |                                                      |
| `tableBrowser.showReferencedBy` | —                  | Referenced by choices for the selected rows          |
| `tableBrowser.pasteAsNewRows`   | ⇧⌘V / Ctrl+Shift+V | Grid focused and editable; the mapping preview       |

Menus: `objectContext` "Open data" on tables, views and materialized views; the grid's context menu has the quick
filters, Edit N rows…, duplicate and delete, Paste as new rows… (also on the empty space below the rows), and every
feature's `gridContext` items (`target: { ref, connectionId, tabId,
resultId }`).

## Services and core calls

`table.page` (also the picker's lookups), `table.count` (also Referenced by's Count), `table.sql`, `table.key`,
`schema.table` (also referenced and referencing tables), `results.copy`, `results.close`,
`edits.preview`, `edits.commit`, `uiState.get`/`set`; the `activeRow` and `executionConfirm` services, toasts and
the clipboard.

## Mock core

`packages/mock-core/src/handlers/table.ts` now filters and sorts tables of up to 1,000,000 rows (it stopped at
200,000), so the huge scenario's `big_events` can be sorted and filtered (acceptance criterion 1). Sort keys are
read once per row, and for generated tables, which never change, the last four orders are kept so paging a sorted
million rows doesn't sort again.
