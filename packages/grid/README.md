# @suite/grid

`<DataGrid>`: the virtualized, keyboard-first data grid (spec 02 §9.4, WP 1.9). It shows rows from a `RowSource`
and emits events; the owning feature decides what they do.

```bash
pnpm --filter @suite/grid dev        # the demo: 1,000,000 × 20 synthetic rows
pnpm vitest run --project grid       # unit and component tests
pnpm --filter @suite/grid test:web   # Chromium: performance, alignment, memory, screenshots, axe, keyboard
```

The demo has controls for the dataset size, fetch latency, density, row numbers, read-only and theme, and shows
the last event the grid emitted. It is also the edit-state playground: it stages every `edit`, `set-null`,
`insert-row` and `delete-rows` in a local `GridEditState` (`dev/edit-state.ts`), as an owner would, so the overlay
can be tried; "Discard changes" clears it. The browser tests drive it through the query string: `?rows=`,
`?latency=` (ms), `?cacheRows=`, `?rowNumbers=1`, `?readOnly=1`, `?theme=dark`, `?density=comfortable` and
`?editorSlot=1` (an `editor-owner_id` slot that offers three owners and stages one with `commit`). `test:web` saves light and dark,
compact and comfortable screenshots to `test-results/grid/`.

## Props and events

Props: `source`, `editState`, `readOnly`, `pinnable`, `sort`, `density` (default: follow `data-density` on `<html>`), `nullText`, `rowNumbers`,
`alternateRows`, `contextMenu` (`(target: GridTarget) => GridMenuItem[]`), and `labels` (the grid's own text,
English by default, for the owner to localize). A `cell-<column key>` slot replaces a column's renderer and gets
`{ value, row, column }`; its editing twin, an `editor-<column key>` slot, replaces the built-in editor for that
column (see Editing).

Events: `sort-change`, `header-filter`, `column-resize`, `column-reorder`, `column-visibility`, `column-pin`
(`{ pinned }`: every pinned column, in display order, after the column menu's Pin/Unpin column, which shows only
with the `pinnable` prop: an owner that sets it must pass the pins back in its columns), `selection-change`,
`edit`, `set-null`, `insert-row`, `copy`, `paste`, `delete-rows`, `open-cell` and `follow-fk` (payloads in spec 02
§9.4). The grid shows header
changes at once from local state and never mutates its columns; the owner persists them, and new columns from the
owner replace the local state. Text uses `--suite-grid-font-family` (default `--suite-font-mono`) and
`--suite-grid-font-size` (default 12 px) from `<html>`, which the app sets from the grid font settings; row and header
heights follow the font size and the density (`src/metrics.ts`: 31/36 px rows at 12 px). The header has two lines (WP 1.9 §3):
key icons, the name, the sort indicator and the filter and menu buttons, then the type name below in a smaller muted
style, so long names truncate later; its height (46/51 px at 12 px) is two lines plus the density's padding, and the
row virtualizer, the frozen panes and the scroll mapping all take it from `gridMetrics`. Autosize fits the wider line. Colours come only from theme tokens (`--grid-*` and the shadcn tokens);
`src/__tests__/theme.test.ts` fails on a hard-coded colour.

## Selection

`src/selection/model.ts` is pure: an active cell, an anchor, and a list of ranges (normalized, end-exclusive like
`RowRange`). Columns are display positions among the visible columns (pinned first), so hidden columns are never
reachable and every motion moves on screen. `selection-change` reports ranges in source column indexes: a display
range over reordered, hidden or pinned columns splits into one `RowRange` per consecutive run.

- Click selects a cell; Shift+click and drag extend from the active cell; Mod+click adds a range.
- The gutter selects rows (Shift extends, Mod adds). Mod+click on a header selects the column (Mod+Shift+click
  extends); a plain click still sorts. The header's context menu has "Select column".
- A right-click inside the selection keeps it; elsewhere it picks the cell or row first.
- Selection renders from one shallow state object read by the visible cells (`aria-selected`, `data-selected`,
  `data-active`); nothing is watched per cell.

## Keys

Mod is ⌘ on macOS and Ctrl elsewhere (03 §7.2). Keys with Alt or the other platform's modifier pass through to
the app.

| Key                            | Action                                                                                                   |
| ------------------------------ | -------------------------------------------------------------------------------------------------------- |
| Arrows, Page Up/Down, Home/End | Move the active cell; the grid scrolls it into view                                                      |
| Mod+Arrows, Mod+Home/End       | Jump to the first or last row or column, or the grid's corners                                           |
| Shift + any of the above       | Extend the selection's far corner; the active cell stays                                                 |
| Tab / Shift+Tab                | Next or previous cell, wrapping rows; past the grid's ends, or right after Escape, focus leaves the grid |
| Mod+A                          | Select all                                                                                               |
| Mod+C                          | Emit `copy` (TSV, no headers); the owner formats and writes the clipboard                                |
| Mod+V                          | Read clipboard text, parse TSV or CSV, emit `paste` at the active cell                                   |
| Delete / Backspace             | Whole rows selected: emit `delete-rows`. Otherwise clear the selected cells (see Editing)                |
| Space                          | Emit `open-cell` (row detail)                                                                            |
| Escape                         | Collapse the selection to the active cell; with nothing to collapse, the key is the owner's              |
| Enter / F2                     | Edit the active cell                                                                                     |
| A printable character          | Edit the active cell, starting from that character                                                       |
| Shift+F10, context-menu key    | Open the context menu at the active cell                                                                 |

Mod+V is the only time the grid reads the clipboard. Paste parsing (`src/clipboard/`) handles quoted cells with
embedded delimiters, line breaks and doubled quotes, CRLF, and one trailing line break. A tab outside quotes
means TSV; without one, the text is CSV only when several lines have the same comma-separated cell count, so a
single line of prose with a comma stays one cell.

`parseClipboard(text)` (exported, database 1.x §4.2) is the same parser, for an owner command that reads the
clipboard itself, such as paste as new rows: it returns `{ format: 'tsv' | 'csv', matrix }`.

## Editing

The grid never applies an edit. It emits `edit { row, column, value }` (an `EditValue`), `set-null { cells }`,
`insert-row { after }` and `delete-rows { rows }`; the owner stages the change and passes a new `editState` back.

- **Editors by kind** (`src/editing/`): one-line text (text, uuid, interval, other); numbers, right-aligned
  (number, bigint, decimal); a switch for booleans; a native select of `enumValues` for enums; date, time and
  timestamp as the raw text the database stores. JSON, and text longer than 100 characters or with a line break,
  open a popover editor (a `CommonTextarea`): Enter adds a line, Mod+Enter or Save commits. Binary, arrays and
  large values are edited in the row detail panel, not in the grid.
- **Validation** (`validate.ts`, pure) turns the typed text into the `EditValue` for the column's kind, or an
  error shown under the editor that blocks the commit. Values are never coerced lossily: bigint and decimal stay
  exact text and never pass through `Number`, an integer too big for a double in a `number` column becomes a
  `bigint`, JSON keeps the raw text the user typed (it is only parsed to check it), and dates and times are never
  parsed into a `Date`. Empty input outside text is NULL in a nullable column and an error otherwise; in a text
  column it is the empty string.
- **Finishing:** Enter commits and stays, Tab and Shift+Tab commit and move, Escape cancels. Each edit finishes
  once; an editor nobody typed in commits the value it started from, so a NULL stays NULL, and a value equal to
  the cell's emits nothing. Focus returns to the grid with the edited cell active (or the next one, for Tab).
  Clicking elsewhere commits a valid value (an invalid one is discarded, except in the popover, which stays open
  with its error) and leaves focus where the user clicked; the window going to the background leaves the edit
  open. Keys during IME composition belong to the IME. The editor sits in its pane outside the virtualized rows,
  so it survives its row scrolling out and back; it closes, emitting nothing, when the source, its columns or the
  number of rows change under it.
- **Menu:** on a cell, "Edit cell", "Set NULL" (one `set-null` for the selected editable, nullable cells), "Set
  DEFAULT" (one `edit` with `{ $default: true }` per selected editable cell) and "Insert row" (also on the gutter;
  `after` is the row). They stay in the menu, disabled, where they don't apply. Bulk actions act on at most 10,000
  selected cells; a bigger selection disables them.
- **Delete / Backspace** on cells emits one `set-null` for the nullable ones and an `edit` with `''` for
  non-nullable text cells; other cells are left alone.
- **Read-only:** with `readOnly`, or on a column with `editable: false`, no editor opens by any path (Enter, F2,
  typing, the menu), nothing is cleared (a read-only grid emits no `delete-rows` either), Set NULL and Set DEFAULT skip the cell, and Mod+V emits no `paste` when
  the active cell can't be edited. Deleted rows can't be edited either.
- **Editor slot** (database 1.x §3.3): an `editor-<column key>` slot replaces the built-in editor for its column,
  rendered in the same editor box (pinned or scrolling pane). It gets `EditorSlotProps` (exported as a type):
  `row`, `column`, `value` (staged, else the source's), `initialText` (the printable key that started the edit),
  `labels`, `commit(value, move)` (emits `edit` once, nothing when the value is unchanged), `finish(move)` (ends the
  edit without emitting, after the owner staged several cells itself) and `validate(text)` (the built-in editor's
  rules for the column: `{ ok: true, value }` or `{ ok: false, message }` with the localized error). The grid keeps
  everything else: when an editor may open (never read-only, on `editable: false` or on deleted rows), its position,
  focus return and Tab movement (`move` as for the built-in editors, `blur` leaves focus where it went), closing
  when the source, its columns or the rows change, and pointer and context-menu events stopping at the editor box.
  Only the first `commit` or `finish` of an edit counts; a slot's calls after its edit closed do nothing. The slot
  focuses its own control when it mounts. The table browser fills it with the foreign-key picker.

## Edit-state overlay

`editState` (`GridEditState`) is drawn over the source's rows (`src/editing/overlay.ts`), and every state has a sign
besides colour (03 §9):

- **Dirty cells** (`dirty`): the `--grid-dirty` background and a corner marker (`data-dirty`).
- **Inserted rows** are the rows after `rowCount`: the grid shows `rowCount + inserted.length` rows, and row
  `rowCount + i` is the owner's inserted row `i`, so number them `rowCount`, `rowCount + 1`, … They get a `+` in the
  gutter (the gutter shows whenever there are inserted rows, even without row numbers), the `--grid-inserted`
  background, and their staged values. Their unset cells render empty and edit from NULL.
- **Deleted rows** (`deleted`): struck through, with the `--grid-deleted` background.
- **Staged values:** `valueAt(row, key)` replaces the source's value (a staged NULL shows as NULL) in dirty cells
  and inserted rows. The grid asks `valueAt` only for those cells, so a clean row costs one Map lookup. Pass a new
  `editState` object when staged edits change; the visible rows re-render from it.

## Context menu and foreign keys

Right-click (or Shift+F10) asks `contextMenu(target)` for the cell, gutter, header or empty target and shows the
owner's items, a separator, then the grid's: the editing items (see Editing; none in a read-only grid), Copy, Copy
with headers, Copy as (CSV, CSV with headers, and JSON, Markdown and SQL INSERT, which always name the columns),
"Select column" on a header, and "Open referenced row" on a non-NULL foreign-key cell. With no
items, no menu opens. Closing the menu returns focus to the grid. Foreign-key cells also show an arrow button
that emits `follow-fk` without changing the selection.

## Accessibility

The focused scroll element is the WAI-ARIA `grid`: `aria-rowcount` and `aria-colcount` give the virtual size,
`aria-multiselectable` is set, and `aria-activedescendant` names the active cell while it is rendered (a jump
scrolls it in first). Rows carry `aria-rowindex` (the header row is 1) and cells `aria-colindex` in display
order. A row's pinned and scrolling parts are two ARIA rows with the same `aria-rowindex`: the panes keep the
cells in separate DOM parents, and axe doesn't accept `aria-owns` to rejoin them. Placeholder rows are
`aria-busy`; the row-number gutter is `aria-hidden`. Sort changes the owner applies are announced in a polite
live region. `test/browser/a11y.spec.ts` runs axe-core on the demo (light, dark, with a selection, and on the open
menu) and fails on serious or critical violations; `test/browser/keyboard.spec.ts` operates the demo by keyboard
alone.

## Layout

One scroll element holds a sticky header and two panes: the frozen pane (row-number gutter and pinned columns,
`position: sticky` to the left edge) and the scrolling pane. Because everything scrolls in one element, the
browser keeps the panes aligned; there is no scroll syncing in JavaScript. Rows and the scrolling columns are
virtualized with `@tanstack/vue-virtual`, so the DOM holds only the visible window plus a small overscan. Rows
are read from `RowSource.getRow` on every render and never copied; `RowSource.version` is the only reactive
signal. `ensureRange` is called at most once per animation frame, for the visible rows plus 100 on each side.

### Results taller than the browser allows (scaled scrolling)

Chromium caps an element's height at 2^25 layout pixels, which page zoom and device scaling divide: 33,554,428 CSS
px at 1×, 16,777,216 at 2× (a Retina screen in the app, where 1,000,000 rows of 24 px used to stop at row
699,058; issue #69). **Decision: scaled scrolling** (`src/virtual/scale.ts`), keeping TanStack Virtual:

- The rows canvas is capped at `MAX_SCROLL_HEIGHT` (8,000,000 px: safe up to 4× zoom times device scaling).
  Below the cap nothing changes. Past it the scroll position maps linearly to an offset in the full-size content,
  exact at both ends, and the row virtualizer is fed that offset (`src/virtual/rows.ts` wraps its
  `observeElementOffset`). Rows render at their real height around the viewport; only the scrollbar's resolution
  changes (one scrollbar pixel is 3 px of rows at 1,000,000 rows, 90 px at 30,000,000).
- Keyboard and programmatic scrolling (`reveal`: arrows, Page Up/Down, Mod+Home/End, selection follow) work in
  full-size offsets. The scroll map remembers the exact offset it scrolled to while the browser stays at the
  scroll position it gave out, so a jump lands on the row, not up to half a scrollbar pixel off.
- Past the cap the grid takes the wheel (a non-passive listener that cancels nothing below the cap) and moves the
  content 1:1; the native wheel would move it `ratio` times as far. Ctrl+wheel stays the browser's zoom.
- The rows sit in a block that moves with the scroll position; a row's own transform changes only every 1,000
  rows, so a scroll frame writes one style, not one per row (per-row writes cost about 30% more CPU per frame).

`test/browser/scroll-scale.spec.ts` drags the scrollbar to the bottom and presses Mod+End with 1,000,000 rows
(at 1× and at 2× zoom) and 30,000,000 rows, and checks the last row is shown whole with `aria-rowindex` =
rowCount + 1. The perf spec's fling is defined in rows (about 170 a second), so past the cap it moves the
scrollbar `1 / ratio` as far.

## Day-one spike: DOM or canvas

**Decision: DOM.** The cell area stays in the DOM; no canvas renderer.

Measured on 2026-10-09 with `test/browser/performance.spec.ts` (the demo's 1,000,000 × 20 source, a 1440 × 900
Chromium window, the Vite dev build with Vue in development mode, a scripted 10 s scroll at about 170 rows a
second while sweeping the full width sideways and back), on an Apple Silicon Mac with 8 cores:

| Measure                                                         | Result          | Budget   |
| --------------------------------------------------------------- | --------------- | -------- |
| Average frame rate                                              | 58.5–60.0 fps   | ≥ 55 fps |
| Main-thread CPU per frame (trace thread time)                   | 6.3–7.8 ms      | ≤ 10 ms  |
| Longest main-thread task, CPU time                              | 11–19 ms        | ≤ 50 ms  |
| Longest main-thread task, wall clock (runs without a stall)     | none over 50 ms | ≤ 50 ms  |
| Heap growth over three full passes, after two warm-up passes    | −0.4 to 0.4 MB  | < 2 MB   |
| Pinned rows and header misaligned during 120 fast two-way jumps | 0               | 0        |

The machine was running other agents and builds during the spike (load average 35–65 on 8 cores). In some runs
the longtask API reported single tasks of 66 ms to 6.2 s. A Chrome trace of each one showed 4–19 ms of thread
CPU time: the OS had kept the renderer thread off the CPU (text shaping or a scroll-layer update stalled, with
no CPU time spent). The grid's own work stays far inside the budget, so DOM rendering stands.

Because of that, the performance test always asserts the grid's own CPU time (longest task and per frame). It
asserts the wall-clock criterion (fps and longtask) when the machine isn't overloaded (load average at most the
core count), and always when `GRID_PERF_STRICT=1`, which the reference runner should set.

### Profiled again on 2026-10-22 (ROB-170)

Criterion 1 started to miss its CPU budgets by a small margin on the same Mac (an 8-core fanless M1 Air), with no
change to the grid: 10.4 ms per frame at load 4, and a longest task of 54–80 ms. Chrome traces of the scripted
scroll showed one cause in the machine and two in the grid.

- **The machine.** The spike-day grid, run on the same Mac at load 22–29, took 14.5 ms of thread CPU per frame
  where it took 6.3–7.8 ms on 2026-10-09. Thread time is CPU time on whichever core ran the thread, at that
  core's clock: on a hot fanless Mac with every core busy, the same work costs about twice as much. At one load,
  runs agree within about 10%, so repeating a run under load doesn't help. Rerun a failure on a quiet machine
  before blaming the grid.
- **Every row rendered every frame.** A scroll frame brings in about three rows, but the grid rendered all ~90
  row parts and ~1,300 cells again. A row is now a component (`cells/GridRow.vue`) whose props keep their values
  while it stays on screen, so Vue skips it: a frame renders the row parts that came in (about 6) and, only when
  the scrolling columns change, the others (4.7 a frame on average). The scrolling columns keep their array while
  the overscanned columns are the same. The owner's `cell-<key>` slots reach the rows as one prop, since slots
  passed to a component inside a `v-for` compile as dynamic and render it every time. Cells render inline: in
  Vue 3 even a functional component costs an instance and a render effect per cell.
- **The foreign-key arrow's font.** The longest task, 50–54 ms of CPU in every run, was the first foreign-key
  column coming into view: the follow button's `→` is in none of Geist Mono's subsets, and loading the fallback
  font for it took a 22–26 ms layout. An invisible copy on the grid root (`.grid-root::before`) loads that font
  when the grid mounts.

Before and after, alternating runs of the whole spec at load 18–30 (CPU per frame still fails at that load):

| Measure                            | Before       | After        | Budget  |
| ---------------------------------- | ------------ | ------------ | ------- |
| Main-thread CPU per frame          | 16.0–17.5 ms | 11.8–14.2 ms | ≤ 10 ms |
| Longest main-thread task, CPU time | 52–81 ms     | 39–46 ms     | ≤ 50 ms |
| Garbage collections in the scroll  | 21–23        | 13–14        |         |

What a frame still costs, after: about 5 ms of scroll-handler script (mostly mounting the rows that come in),
2.6 ms of layerizing, 2 ms of style and 1 ms each of layout and paint.
