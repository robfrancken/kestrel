# charts

Charts from results (WP 5.15). A **Chart** sub-tab in the query tab's results area turns a result into a bar, line, area, scatter or pie chart.

- It is configured automatically from the column kinds, and the user can change it.
- It stays responsive on a 1,000,000-row result: the core reduces the result to at most 50,000 points (`chart.data`), so rows never cross to the renderer.
- Its settings persist with the query tab, and **Save chart** writes them to the saved query.

## How it fits in

- **Hosting:** the chart is a result view (`resultViews` in `feature.ts`), which the query tab hosts as a sub-tab. Neither feature imports the other.
  - "Chart" on a result's toolbar runs `charts.show`, which runs the query feature's `query.showResultView { view: 'chart', tabId, resultId }`.
  - The query tab gives the view a `ResultViewHost`: the tab's results as the grids show them, the result it was opened from, the tab's saved query, and the view's own state in the tab's payload.
- **Session** (`composables/session.ts`): one per query tab, kept in `stores/charts.ts` while the sub-tab is hidden, and disposed with it.
  - **Which result it draws** (`model/source.ts`): the one the chart was opened from; after a new run, the result of the same statement.
  - **Which chart it draws** (`model/fit.ts`, `model/suggest.ts`): the tab's own, else the saved query's `meta.chart`, as long as it still fits the result's columns; else the suggestion, with a notice.
  - **When it asks the core:** `chart.data` 100 ms after the last change, aborting the request before.
- **Points:** `chart.data` is computed in the core with the shared rules in `@suite/sql-tools`. Line and area keep each x range's lowest and highest point, scatter keeps every n-th row, and aggregates group equal x ranges. A category axis keeps 1,000 categories and folds the rest into Other. The notices say which happened (`composables/notices.ts`).
- **Drawing:** SVG drawn in Vue from one pure model, `plot/layout.ts`, which the export draws too.
  - Text is interpolation only, never `v-html`.
  - Every label from the database passes `visibleControls`; axis labels are clipped to 24 characters.
  - Colours come from the theme's `chart-1`…`chart-5` tokens in fixed order, never cycled. Series are also told apart by dash and marker, the legend (two series or more) and direct labels (two to four lines).
  - Lines are drawn at most four points per pixel column and scatter one point per pixel; the cursor and the table read every point.
- **Keyboard** (`components/ChartPlot.vue`): the plot is one tab stop with `role="application"`.
  - ← → Home End PageUp PageDown move a cursor along x; ↑ ↓ change series; Escape hides the tooltip.
  - A polite live region says where the cursor is.
  - The Data switch shows the points as a virtualized table (`components/ChartTable.vue`), the full non-visual alternative.
- **Export** (`export/`): **Export ▾** writes SVG or PNG and **Copy ▾** copies the image or the data.
  - `export/svg.ts` writes the plot as a standalone SVG at the size the screen last drew it (`session.drawn`), with the legend above it and the theme's colours read from the tokens. Every label passes `visibleControls`, then `escapeXml`. Ids are generated, and the SVG holds no script, `foreignObject`, link, image or style attribute.
  - The PNG is the SVG drawn at twice its size (`svgToPng`). When its base64 is over `CHART_EXPORT_MAX_BYTES`, it is drawn at its own size, then refused with a toast.
  - `export/save.ts` asks where to save with `pickExportPath` (main's save dialog, which grants the core that one path, or a prompt in a browser), and `chart.export` writes the file. Copy puts the PNG on the clipboard (`clipboard.writeImage`).
  - **Copy data** writes the data table's rows as tab-separated text (`export/tsv.ts`) with `results.copy`'s escapes (`\t`, `\n`, `\r`, `\\`). Numbers are written plain, never grouped.

## Commands

| Id                  | Where                                                                          | What it does                                                                                               |
| ------------------- | ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| `charts.show`       | Result toolbar ("Chart"), palette ("Chart the result")                         | `{ tabId?, resultId? }`: opens the Chart sub-tab through `query.showResultView`                            |
| `charts.toggleData` | Palette                                                                        | The chart, or its data as a table                                                                          |
| `charts.save`       | Toolbar (when the tab edits a saved query whose chart isn't this one), palette | Writes the chart to the saved query's `meta.chart`, with the query as stored, so unsaved SQL stays unsaved |
| `charts.close`      | Toolbar, palette                                                               | Closes the sub-tab; the tab drops its state                                                                |
| `charts.exportSvg`  | Toolbar (Export ▾), palette                                                    | Saves the chart as SVG to a file the user picks                                                            |
| `charts.exportPng`  | Toolbar (Export ▾), palette                                                    | Saves the chart as PNG, at twice its size on screen                                                        |
| `charts.copyImage`  | Toolbar (Copy ▾), palette                                                      | Puts the chart on the clipboard as a PNG                                                                   |
| `charts.copyData`   | Toolbar (Copy ▾), palette                                                      | Puts the chart's data on the clipboard as tab-separated text                                               |

## Tests

- **Unit tests** (`__tests__/`): the model, the plot, the export and the session run against the mock core. The view runs in a stand-in host tab, because the query feature can't be imported here (`__tests__/host.ts`).
- **Browser specs:** `packages/app/test/browser/charts.spec.ts`, `charts.perf.spec.ts` and `a11y/keyboard-charts.spec.ts`.
- **E2e:** `e2e/specs/charts.spec.ts`, which runs on `dev`.
