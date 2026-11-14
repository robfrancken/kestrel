# Staged edits (`shared/edits`)

WP 2.2 item 6, DATA-6, SAFE-5. Changes to a grid's rows are staged here, drawn by the grid through
`GridEditState`, reviewed as the exact SQL `edits.preview` returns, and committed with that preview's token. Any
feature may import it (a carve-out from WP 0.4's `shared/`). It knows nothing about tables or tabs: the owner gives
it the columns and a way to read the original rows. The table browser uses it; WP 3.1 reuses it for query results.

## The store

```ts
import { createEditStore, editStoreFor, disposeEditStore } from '../shared/edits';

const edits = createEditStore({
  columns: () => editColumns, // EditColumn[]: key, name, kind, nullable, editable, hasDefault, autoIncrement, enumValues
  rowCount: () => source.rowCount.value, // inserted rows are numbered from here
  row: (index) => source.getRow(index), // read once per row, when it is first changed
});

<DataGrid :edit-state="edits.state.value" … />
```

`editStoreFor(tabId, options)` keeps one store per tab; `disposeEditStore(tabId)` drops it when the tab closes.

| Member                                      | What it does                                                                                      |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `state`                                     | `ShallowRef<GridEditState>`, a new object after every change                                      |
| `pending`, `canUndo`, `canRedo`             | How many `RowChange`s a commit would send; undo and redo availability                             |
| `edit`, `editMany`, `setNull`, `setDefault` | Stage values (`{ $default: true }` is DEFAULT); a value equal to the original unstages the cell   |
| `insert(values?)`, `duplicate(rows)`        | Append rows after `rowCount` with temporary ids `new-1`, `new-2`…; duplicates skip auto-increment |
| `deleteRows(rows)`                          | Mark source rows deleted; an inserted row is removed instead                                      |
| `paste(anchor, matrix, columnOrder)`        | Text parsed per kind across the visible columns; rows past the end become inserts                 |
| `rowCount()`                                | The owner's source row count; inserted rows are numbered from here                                |
| `undo`, `redo`, `discard`                   | Every change above is one undo step; `discard` clears changes and history                         |
| `rowValues(row)`, `staged(row, column)`     | A row with staged values applied (for a row detail panel); one staged value                       |
| `warnings()`                                | NOT NULL set to NULL; NOT NULL without a default left out of an insert                            |
| `toRowChanges(keyColumns)`                  | `RowChange[]`: deletes, then updates, then inserts, each in row order                             |

Values are never coerced lossily (`parseCellText`): bigint and decimal stay exact text, JSON keeps the text typed,
dates and times are never parsed into a `Date`. Keys in `WHERE` are the key columns' original values, so editing a
key column still finds its row. Rows are indexes into the owner's source: when the source changes (a new page), the
owner discards or commits first.

## Review and commit

```ts
const session = createEditCommit({ core, services }, edits, () => ({ ref, keyColumns }));
const review = createReview(session); // open, loading, busy, review, error; start(), commit(), close()

<ReviewDialog :open="review.open.value" :statements="review.review.value?.statements ?? []" :labels="labels" … />
```

- `preview()` calls `edits.preview` with the staged changes; the dialog shows the statements in a read-only
  `SqlEditor`.
- `commit()` sends exactly the previewed changes with `confirmationToken` from the preview (spec 02 §5.13). When
  `confirmation.requireTypedName` is true, the `executionConfirm` service runs first with origin `grid`. If anything
  was staged after the preview, it returns `stale` and nothing runs.
- `applied`: the store is cleared, and the outcome maps the core's returned rows back: `updated` (source row →
  values), `inserted` (temporary id → real key and values), `deleted`. The owner then reloads its rows.
- `failed`: everything stays staged and the dialog shows the `SuiteError` in `ErrorBlock`.
- `ReviewDialog` takes its text as `labels` (shared code has no locale catalog), like the grid.
- With `changes` (`describeChanges(review, edits.columns())`, UI-4b) it lists each change in words, keyed by the row's
  original key ("10482 status paid → shipped"; a new row, a deleted one, DEFAULT in the owner's words), and folds the
  statements behind `labels.showSql`. Values are plain text, cut at 200 characters, never HTML.

## Selected rows and bulk edit (database 1.x §4, DATA-14)

```ts
import { createActiveRowBulk, fetchRows, selectedRows } from '../shared/edits';

const selected = selectedRows(selection.ranges, selection.active); // { rows: ≤ 10,000 sorted, total }
await fetchRows(source, selected.rows); // one ensureRange over the rows' span, before the store reads them
activeRow.set({ …, bulk: createActiveRowBulk({ store, selected, structure, canEdit }) });
```

- `selectedRows` merges overlapping ranges, lists at most `MAX_SELECTED_ROWS` (10,000) and counts the rest. With
  no range it is the active row. Both grid owners use it for duplicate, delete and bulk edit.
- `bulkValues(store, rows, column)` is `{ same: true, value }` when every row has the same value (staged values
  applied, inserted rows included; a staged DEFAULT differs from NULL), else `{ same: false }`.
- `stageOnRows(store, rows, values)` stages the values on every row through `editMany`: one undo step, one
  `RowChange` per row (an `UPDATE … WHERE <key>` for a source row, the value in an inserted row's `INSERT`).
- `uniqueColumns(structure)` is the table's column names that can't take one value on several rows: the primary
  key, single-column unique constraints and single-column unique indexes (expression indexes are left out). A column
  of a composite unique key stays editable: the database decides at commit, and its error keeps everything staged.
- `createActiveRowBulk` is the `ActiveRowBulk` (shell types, 02 §9.3) an owner publishes for two or more selected
  rows: `rows` without those marked for deletion, `skipped.deleted` and `skipped.overLimit`, `valueOf` memoised per
  store state, `blocked(key)` by the column's table name (so an aliased result column is still blocked), and
  `setValues` staging on every row except in blocked columns, and nothing once `canEdit()` says no.

## Paste as new rows (database 1.x §4, DATA-15)

```ts
import { PasteRowsDialog, stagePaste, type PasteRowsLabels } from '../shared/edits';

<PasteRowsDialog :open="open" :text="clipboardText" :visible="visibleEditColumns" :table="table" :labels="labels"
                 @add="(plan) => stagePaste(store, plan)" @cancel="open = false" />
```

The owner's paste-as-new-rows command reads the clipboard and opens the dialog; Mod+V is unchanged (it overwrites
cells and appends rows past the end).

- `planPaste(matrix, visible, header?)` (`matrix` from `parseClipboard` in `@suite/grid`, `visible` the grid's
  visible `EditColumn`s in display order): more than `MAX_PASTE_ROWS` (10,000) data rows is `tooMany`, decided
  before any cell is parsed; no data rows is `empty`.
- **Header:** "First row is a header" starts ticked when every cell of the first line names a visible column
  (case-insensitively). With a header, clipboard columns map by name and unmatched ones to Skip; without one, by
  position over the visible columns, leaving out the columns the database fills in (auto-increment, identity,
  generated) when the clipboard has fewer columns than the grid shows.
- **Database-filled columns** are never pasted by default: a clipboard column that lines up with one starts at Skip
  and shows "the database usually fills this in"; mapping it explicitly keeps the note.
- Cells parse with `parseCellText` (as Mod+V). Rows with errors are listed and skipped; short lines leave their
  missing cells out of the insert (the column default) and are counted in `short`.
- `remap(plan, index, target)` is the preview's select: a column that had `target` goes to Skip, and the cells are
  checked again. `addableRows(plan)` is what Add stages.
- `stagePaste(store, plan)` stages the valid rows through `store.paste()`, anchored at the first row past the end
  with the mapped column order, so every line becomes an insert with the mapped values only, all one undo step.
- `PasteRowsDialog` shows the header checkbox, one select per clipboard column, a five-row preview (cells that
  don't parse marked with an icon and text, not colour alone), the error and short-line notes, Cancel and **Add N
  rows**: the default button, and Enter accepts. Test ids are `edits.pasteRows.*`. Its `labels` are functions where
  a count goes in, so the owner can choose plural forms.
