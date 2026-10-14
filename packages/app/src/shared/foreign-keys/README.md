# Foreign keys (`shared/foreign-keys`)

Database 1.x §3 (WP 10.1): DATA-7, DATA-12, DATA-13. Any feature may import it (a carve-out from WP 0.4's
`shared/`, like `shared/edits`). It knows tables only through `TableStructure` and the core's `table.*` reads; the
owner of a grid (the table browser) wires it to its rows and publishes it through `ActiveRow`.

## The other table

```ts
import { referencedRowTarget, relatedRef } from '../shared/foreign-keys';

const schemas = ctx.context.get('connection.capabilities')?.schemas ?? true;
relatedRef(from, { schema: fk.referencedSchema, table: fk.referencedTable }, schemas);
```

`relatedRef` is the `ObjectRef` of a table a foreign key (or a `referencedBy` entry) names. On engines with schemas
the name's `schema` is a schema; MySQL and MariaDB have none and report the **other database** there (null when it
is this one), so it becomes `database`. SQLite keeps its own database. Open referenced row (DATA-7), the picker and
Referenced by all use it, so a cross-database key on MySQL opens the right table.

`referencedRowTarget` is Open referenced row: the referenced table filtered with `eq` on every referenced column,
from this row's values of every column of the key; null when a value is NULL or the column is in no key.

## Filters

`filters.ts` builds the only filters this module sends: `eq`, `in`, `contains` and nested `and`/`or` groups, never
`raw` and never SQL text (SAFE-3).

## The display column (`display.ts`)

What the picker shows and searches next to the key, the first that applies (§3.2): the user's choice while it is
still a non-key text column (`KEYS_ONLY`, the empty string, is the saved choice "Keys only"); a column named
`name`, `title`, `label`, `display_name`, `full_name`, `username`, `email`, `slug` or `code`; a column whose name
ends in `name`; the first text column; none. JSON, binary, enums and the key itself are never chosen. The choice is
kept in `uiState` under `fkDisplayKey(connectionId, ref)` (`tableBrowser.fkDisplay:<conn>:<db>.<schema>.<table>`).

## Lookups (`lookup.ts`)

```ts
const found = narrowestKey(structure, column); // { key, others }: fewest columns, then constraint name
const lookup = createForeignKeyLookup(core, {
  foreignKey: found.key,
  keyColumns,
  target,
  targetRef,
  override,
});
```

`search(text, signal)` reads the referenced table through `table.page` (an `app` read on the `browse` session: gated
and in the console log) with only the key and display columns, sorted by the key, `offset: 0`:

- empty text: the first 50 rows;
- a single-column key and text that parses as its kind (`parseCellText`): the exact row (`eq`, `limit: 1`);
- a display column and text: rows whose display column `contains` the text (`limit: 50`).

The reads run together and merge exact-first, without duplicates, at most 50 (`LOOKUP_LIMIT`). Every result is
closed with `results.close` as soon as its rows are in; the caller's signal and a 5-second timeout
(`LOOKUP_TIMEOUT_MS`, rejecting `TIMEOUT`) abort the reads, and a failing read aborts the other. Option `values` are
keyed by **this row's** column keys. `setDisplayColumn(name)` saves the choice (null saves Keys only).
`otherKeys(lookup, column)` lists the other keys a column is in, when the owner passed `otherKeys`; row detail shows
them under the field.

## Rows that reference a row (`references.ts`)

`resolveReferences` resolves each `TableStructure.referencedBy` entry through the referencing table's own structure
and its foreign key with the same constraint name (an SQLite key declared without columns points at the primary
key); entries that don't resolve are left out. `referenceFilter(reference, rows, inserted)` builds the filter for the
selected rows' **original** values: `eq` on each column for one row; for up to 1,000 rows (`REFERENCE_ROW_LIMIT`)
`in` for a single-column key or an OR of AND groups, duplicates collapsed. It refuses new rows (`inserted`), NULL
referenced values (`null`) and bigger selections (`tooMany`). `rowReference` makes a `RowReference`: `count` is an
exact `table.count` with the caller's signal, run only when asked; `open` is the owner's opener.

## The picker (`ForeignKeyPicker.vue`)

A WAI-ARIA combobox on `CommonCombobox*` (input, a floating list, `aria-activedescendant`), with text from a `labels`
prop (`foreignKeyLabels(t, '<feature>.…')`, keys in `labels.ts`) like the grid and `ReviewDialog`.

```vue
<ForeignKeyPicker :lookup :initial-text :allow-null :labels variant="cell" | "popover" :error
                  @pick="(option, move) => …" @text="(text, move) => …" @cancel="…" />
```

It searches at once from `initialText`, then 150 ms after the last keystroke, aborting the search before; results
are cleared while a search is on its way, so nothing stale can be picked. ↑/↓ move; Enter picks the highlighted row
or emits `text` when nothing is highlighted; in a cell Tab and Shift+Tab pick and move; Escape cancels; keys during IME
composition belong to the IME. NULL ends the list when `allowNull`, and is picked only after the user moves to it.
A failed search shows its message (or "slow" for `TIMEOUT`) as text inside the list. The footer names the table and
display column; **Shown by** switches it (out of the Tab order in a cell, reachable in a popover). In a cell, focus
leaving the input emits `text` with move `blur`. Test ids: `foreignKeys.picker`, `.input`, `.list`, `.option.<i>`,
`.null`, `.loading`, `.empty`, `.error`, `.invalid`, `.footer`, `.shownBy`, `.shownBy.<column>`, `.shownBy.keysOnly`.

## Who uses it

- Table browser: the grid's `editor-<column key>` slot for foreign-key columns, Open referenced row, Referenced by
  in the grid menu and `tableBrowser.showReferencedBy`, and the `ActiveRow` members `setValues`,
  `foreignKeyLookup` and `referencedBy`.
- Row detail: Pick… (the picker in a popover) and the Referenced by section, through `ActiveRow` only.
