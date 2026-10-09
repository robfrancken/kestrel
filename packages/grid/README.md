# @suite/grid

`<DataGrid>`: the virtualized, keyboard-first data grid (spec 02 §9.4, WP 1.9). It shows rows from a `RowSource`
and emits events; the owning feature decides what they do.

```bash
pnpm --filter @suite/grid dev        # the demo: 1,000,000 × 20 synthetic rows
pnpm vitest run --project grid       # unit and component tests
pnpm --filter @suite/grid test:web   # Chromium: performance, alignment, memory, header, screenshots
```

The demo has controls for the dataset size, fetch latency, density, row numbers and theme, and shows the last
event the grid emitted. The browser tests drive it through the query string: `?rows=`, `?latency=` (ms),
`?cacheRows=`, `?rowNumbers=1`, `?theme=dark` and `?density=comfortable`. `test:web` saves light and dark,
compact and comfortable screenshots to `test-results/grid/`.

## Props and events (this slice)

Props: `source`, `sort`, `density` (default: follow `data-density` on `<html>`), `nullText`, `rowNumbers`,
`alternateRows`, and `labels` (the grid's own text, English by default, for the owner to localize). A
`cell-<column key>` slot replaces a column's renderer and gets `{ value, row, column }`.

Events: `sort-change`, `header-filter`, `column-resize`, `column-reorder`, `column-visibility`. The grid shows
header changes at once from local state and never mutates its columns; the owner persists them, and new columns
from the owner replace the local state. Colours come only from theme tokens (`--grid-*` and the shadcn tokens);
`src/__tests__/theme.test.ts` fails on a hard-coded colour.

## Layout

One scroll element holds a sticky header and two panes: the frozen pane (row-number gutter and pinned columns,
`position: sticky` to the left edge) and the scrolling pane. Because everything scrolls in one element, the
browser keeps the panes aligned; there is no scroll syncing in JavaScript. Rows and the scrolling columns are
virtualized with `@tanstack/vue-virtual`, so the DOM holds only the visible window plus a small overscan. Rows
are read from `RowSource.getRow` on every render and never copied; `RowSource.version` is the only reactive
signal. `ensureRange` is called at most once per animation frame, for the visible rows plus 100 on each side.

Chromium caps an element's height at about 33,554,000 px, so a single scroll element holds up to about
1,390,000 rows at the compact row height (24 px) and 1,190,000 at the comfortable one (28 px).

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
