# ER diagram (`er-diagram`, WP 5.8)

A schema's tables, columns and foreign keys as a diagram, laid out automatically: one **ER diagram** tab per scope (database and schema) in the connection's tab set.

## Opening it

- **Show diagram** on a schema node, or on a database node of an engine without schemas (MySQL, MariaDB, SQLite): the whole scope.
- **Show related tables** on a table node: that table and the tables its keys link it to, both ways, 1–3 keys away (the toolbar's Depth).
- The palette's **Show ER diagram**: the connection's current scope.

## Loading

`composables/session.ts`, one per tab (`stores/diagram.ts`):

- **Whole scope:** `schema.objects` counts the tables first. An empty scope shows "This schema has no tables." with Create table. One with more than `DIAGRAM_MAX_TABLES` (500) opens on a picker (`schema.search`), whose tables open in related mode. Otherwise one `schema.tables` reads them all; the core uses the driver's bulk read where it has one and caches each table.
- **Related mode:** `model/related.ts` walks the keys with `schema.table`, at most 4 reads at a time, up to 500 tables. It never reads the whole scope, so it works in a 10,000-table schema.
- **The rest:** `model/model.ts` builds tables, key markers and one edge per foreign key. A table outside what was read (another schema or database, or past the last hop) is a stub with its name only.
- **Laying out:** `layout/` lays the diagram out with `@dagrejs/dagre` in a module worker, one per layout. It falls back to the main thread if the worker doesn't start; the canvas's `data-layout-runner` says which ran.
- **Cancelling and changes:** closing the tab or loading again aborts what is in flight. A `schema.invalidated` for the scope shows "The schema changed. Reload the diagram."; nothing reloads by itself.

## The canvas

`components/DiagramCanvas.vue` is one SVG drawn from the template, never from markup strings.

- **What it draws:** only the tables in view, plus a quarter on each side, and the focused table always. Below 50 % zoom the column rows go; below 20 %, the text.
- **Edges** run from the referencing column's row to the referenced column's (`view/edges.ts`), with a crow's foot for many, a bar for one, and a circle when the key is optional.
- **Zoom** goes from 5 % to 200 %. Mod+wheel or a pinch zooms at the pointer, and a wheel or a drag on the background pans. The minimap moves the view.
- **Dragging:** drag a table, or nudge it with Shift+arrows, to move it. In the whole-scope view, moves are saved per scope in `uiState` (`erDiagram.layout:<connectionId>:<database>.<schema>`, `composables/positions.ts`) 500 ms after the last one. Re-layout clears them, with Undo.
- **Compact** (Keys only) shrinks the tables in place.
- **The list** (`TableList.vue`) is a combobox to find a table. **The details** (`TableDetails.vue`) show the focused table's columns and keys in words, each key a button to the other table.

Server text (table, column, schema, type and key names, comments) is text only. It goes through `visibleControls` (`#app/shared/controls`), so bidi and control characters show as escapes, and long names are clipped with the full name in a tooltip and the details.

## Export

`export/` and the toolbar's **Export ▾** and **Copy ▾**:

- **SVG and PNG**, of the view or the whole diagram. `export/svg.ts` draws a standalone SVG from the model and the layout, with the theme's colours written in. Every server string shows its control characters as escapes and is then XML-escaped, colours too. The SVG holds no script, `foreignObject`, link, image, `style` attribute or id. The PNG is drawn from it (`#app/shared/svg`, at most 8,192 px a side), at half the size when twice is too big for one message, and refused with a toast after that.
- **Mermaid** (`export/mermaid.ts`): an `erDiagram` of the tables read. Every name and type is cut down to `[A-Za-z0-9_]` (a leading digit gets `t_`), so no server string can add a line, a comment or a directive; names that then collide get `_2`, `_3`. Stubs are left out. The golden file `__tests__/golden/shop.mmd` renders in Mermaid.
- **Saving:** `export/save.ts` asks where to save with `pickExportPath` (main's save dialog, which grants the core that one path, or a prompt in a browser), and `diagram.export` writes the file. **Copy** puts the PNG (`clipboard.writeImage`) or the Mermaid text on the clipboard.

## Keyboard

| Where  | Key                            | Does                                                                    |
| ------ | ------------------------------ | ----------------------------------------------------------------------- |
| Tab    | ⌘F / Ctrl+F (`erDiagram.find`) | Find a table (the list's search)                                        |
| List   | ↑ ↓, Enter, Escape             | Move, focus the table on the canvas, clear the search                   |
| Canvas | Arrow keys                     | The nearest table that way                                              |
| Canvas | Alt+→ / Alt+←                  | The next / previous table the focused one's keys link it to, said aloud |
| Canvas | Home / End                     | The first / last table                                                  |
| Canvas | Enter / Shift+Enter            | Open the table's data / structure                                       |
| Canvas | Shift+arrows (⌘/Ctrl too)      | Move the table 16 px (64 px)                                            |
| Canvas | R / Escape                     | Show related tables / back to the whole schema                          |
| Canvas | + / − / 0                      | Zoom in / out / fit                                                     |
| Canvas | Shift+F10, Menu                | The table's menu: open data, open structure, related, copy name         |

## Commands

`erDiagram.open { ref?, depth? }` (palette, the explorer's context menus), and on the active tab `erDiagram.find`, `.fit`, `.zoomIn`, `.zoomOut`, `.actualSize`, `.showRelated`, `.showSchema`, `.toggleCompact`, `.relayout`, `.openData`, `.openStructure`, `.exportSvg { whole? }`, `.exportPng { whole? }`, `.exportMermaid`, `.copyImage { whole? }` and `.copyMermaid`. Tables open through `tableBrowser.open` and `structure.open`.

## Performance

Building the model is linear. Sizes come from text length, not the DOM. The layout runs off the main thread.

Dagre's ordering phase grows faster than linearly with the largest connected group of tables, which is why the cap is 500 and why each group is laid out on its own. In the unit environment, 300 tables in 30 groups take about 0.2 s, and the worst case, one group of 500 tables with cross-links, about 1.5 s.

ERD-1's budgets are measured in `packages/app/test/browser/er-diagram.perf.spec.ts`: from open to the first laid-out frame under 3 s, then pan and zoom with frame times p95 ≤ 20 ms.

## Tests

- **Unit:** `pnpm test:unit packages/app/src/applets/database/features/er-diagram`.
- **Browser specs:** `packages/app/test/browser/er-diagram.spec.ts`, `er-diagram.perf.spec.ts` (`@perf`) and `a11y/keyboard-er-diagram.spec.ts`. They run on the mock's `?scenario=erDiagram`: 300 tables in schema `app` of prod-eu, with composite, self-referencing, one-to-one and cross-schema keys and a hostile table name.
- **E2e:** the spec `e2e/specs/er-diagram.spec.ts` runs in the daily dev run, against the built app. It also checks that the layout ran in the worker there.
