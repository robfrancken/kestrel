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
