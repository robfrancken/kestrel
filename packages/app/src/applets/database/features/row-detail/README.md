# Row detail (`row-detail`)

WP 2.2 item 9, DATA-8. The right panel `rowDetail`: the active row of whichever grid published one through the
shell's `activeRow` service (spec 02 §9.3), as a form. It works for any grid owner; the table browser publishes its
active row, and query results (WP 3.1) can do the same.

## What it shows

- One field per column of `ActiveRow.columns`: the name, the database type, a NULL toggle and the value.
- Editors by kind: multi-line text (text, other, arrays as JSON text), one-line text (uuid, dates, times,
  timestamps, intervals: the text the database stores, never parsed into a `Date`), numbers (exact text, so bigint
  and decimal never pass through `Number`), a switch for booleans, a list for enums, and JSON pretty-printed and
  checked as it is typed (only valid JSON is committed, as typed).
- Binary: the size and a hex preview of the first bytes, and "Save to file…": the platform's save dialog (in a
  browser, which can't hand out paths, a prompt for one), then `results.saveCell`.
- Large values (`$t: 'large'`): "Load full value" fetches the untruncated value with `results.cell`.

## Editing

When `ActiveRow.editable` is true and the column isn't `editable: false`, a committed value (on change, or the
switch, list or NULL toggle) calls `ActiveRow.setValue(columnKey, value)`; the grid owner stages it. Text that
doesn't parse for the kind shows an error under the field and isn't committed. Turning NULL off sets `''` for text
and `false` for booleans; other kinds wait for a value.

## Foreign keys (database 1.x §3.1, DATA-12, DATA-13)

Row detail still knows nothing about tables: everything comes through `ActiveRow`.

- **Pick…** on each field where `foreignKeyLookup(columnKey)` is non-null and the row is editable opens the shared
  `ForeignKeyPicker` (`variant: 'popover'`) in a popover. A pick calls `setValues` with every column of the key (one
  undo step; `setValue` when the owner has no `setValues` and the key has one column); typed text is committed like
  typing in the field; Escape closes it and returns focus to the button. A column in several keys lists the others
  ("Also in …", from `otherKeys` in `shared/foreign-keys`, which the owner registers).
- **Referenced by** under the fields: one line per `referencedBy()` entry (`orders · customer_id`, the constraint as
  tooltip) with **Open** and **Count**. Count runs an exact count only when clicked, shows a spinner and Cancel, then
  "12 rows"; it is cancelled when the row changes or the panel closes. The owner returns no entries when several
  rows are selected.

## Commands

| Command            | Key                | What it does             |
| ------------------ | ------------------ | ------------------------ |
| `rowDetail.toggle` | ⇧⌘D / Ctrl+Shift+D | Shows or hides the panel |

Grids emit `open-cell` on Space; the table browser runs `rowDetail.toggle` for it.

## Services and core calls

`activeRow` (read), `results.cell`, `results.saveCell`, `PlatformService.saveFile`, `DialogService.prompt`,
`ToastService`.
