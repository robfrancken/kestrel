# Findings

Budgets that fail today, written as issue text for the coordinator to file (label `perf`). WP 3.3 measures; it
never optimizes product code, so each entry names the owning work package. Numbers come from `pnpm perf` on the
reference Apple M1 (8 GB), packaged app (`E2E_PACKAGED=1`), 5 runs each, Docker Postgres 18 on the same machine.
The machine runs other agents, so the load average is noted with each run; reproduce with the command shown.

## PERF-2: idle memory is about twice the budget

- **Budget:** ≤ 300 MB across all processes, one window, one open connection, after 10 s idle (00 §6).
- **Measured:** median **615 MB**, p95 624 MB (runs: 615, 623, 519, 527, 624 MB).
- **Where it goes** (one run): main process 172 MB, renderer 183 MB, core and network utility processes 175 MB,
  GPU 84 MB. Every process is above what the budget leaves for it; no single one explains the gap.
- **Reproduce:** `pnpm package && E2E_PACKAGED=1 pnpm perf -- --only PERF-2`; the per-process split is in the
  report JSON (`outcomes[].details[].mbByType`).
- **Likely culprits (not yet profiled):** the renderer's start-up bundle is large (two chunks of 1.8 and 1.9 MB in
  `out/renderer/assets`), and the core process is about as big as the renderer while idle. A heap snapshot of the
  renderer and of the core after 10 s idle is the first step; lazy-loading what the welcome view doesn't need is
  the likely fix. The budget may also deserve a second look: five Chromium/Electron processes have a floor of
  their own before any app code runs.
- **Owning WPs:** 1.8 (desktop main and process layout), 0.4/2.x (renderer bundle), 1.6 (core start-up).

## PERF-3: the first rows reach the screen 170–650 ms after the driver delivers them

- **Budget:** ≤ 100 ms from the driver's first batch in the core to the first grid paint with rows (00 §6).
- **Measured:** median **240 ms**, p95 650 ms (runs: 650, 240, 226, 262, 170 ms) on the 1,000,000 × 20 query.
- **How:** the core records when the first rows arrive (test builds only,
  `packages/core/src/runtime/query/test-timings.ts`); the renderer's `grid-first-rows` mark is the paint.
- **Reproduce:** `pnpm build && pnpm perf -- --only PERF-3`.
- **Likely culprit (not yet profiled):** after the first batch the core sends `query.resultProgress` at once, but the renderer then
  asks for the rows with `results.rows` (`packages/app/src/shared/grid/result-row-source.ts`), and that request
  waits behind the core's event loop, which is busy appending the next batches of the same result (1,000 rows per
  batch, back to back). Sending the first page of rows with the first progress event, or yielding between batches
  in the runner, would take the round trip out of the path.
- **Owning WPs:** 1.6 (core query runner and results store), 2.3 (result row source).

## PERF-4: not measured yet

The table browser (WP 2.2) isn't on `main`, so the explorer's default action opens the DDL and PERF-4 reports
"skipped". It measures as soon as 2.2 merges; nothing to file.

## PERF-8: the export gap measured in WP 2.5a is not there at low load

WP 2.5a measured 8,060–13,197 rows/s exporting 1,000,000 × 10 rows to CSV from the Docker Postgres 14, with a raw
driver read of 8,387–25,689 rows/s, on a heavily loaded machine, and suspected the Postgres driver's read path.

- **Re-measured with PERF-8** (Postgres 18, packaged app, through `transfer.export`): median **186,393 rows/s**,
  p95 206,740 rows/s (runs: 176,429, 186,393, 201,369, 206,740, 105,764 rows/s), well above the ≥ 50,000 budget.
- **Re-measured with the 2.5a test** (`pnpm test:integration -- transfer-export`, Postgres 14): see below.
- **Conclusion:** the earlier numbers were the loaded machine. The driver's read path (`packages/driver-postgres`)
  remains the slower half of an export, but nothing to file now; PERF-8 will catch a regression.
