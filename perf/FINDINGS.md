# Findings

Budgets that fail today, written as issue text for the coordinator to file (label `perf`). WP 3.3 measures; it
never optimizes product code, so each entry names the owning work package. Numbers come from `pnpm perf` on the
reference Apple M1 (8 GB), packaged app (`E2E_PACKAGED=1`), 5 runs each, Docker Postgres 18 on the same machine.
The machine runs other agents: two full passes (load 7 → 18 during each) agreed within about 8%, and the
second one is `baselines/macos.json`. Reproduce with the command shown.

## PERF-2: idle memory: profiled, re-measured on the private footprint, under budget (#62)

- **Budget (since 2026-10-13):** ≤ 200 MB of private footprint summed over all processes, one window, one open
  SQLite connection, after 10 s idle (00 §6, 04 §6). The working set from `app.getAppMetrics()` is still reported, not
  gated. It was the gated measure before (≤ 300 MB, then 450 MB for 1.0), but on macOS it is the resident set: it
  counts the shared Electron framework once per process and moves about 140 MB between runs on its own.
- **How:** Chromium's `private_footprint_bytes` from a light memory-infra dump (`contentTracing` in the main
  process; all three OSes), with macOS `phys_footprint` as the fallback. The benchmark seeds the database in a first
  launch, then quits and starts the app again before connecting, instead of reloading the window.
- **Was:** 622 MB working set (FINDINGS before #62), or about 245 MB of footprint (perf/MEMORY.md, phase 1).
- **Now:** median **195 MB** footprint (194–197, 5 runs, built app, load 7–8). The working set reads 574 MB on the same
  runs; it was 383–580 MB in other passes the same day.
- **What changed (#62, phase 2):**
  - measuring after a restart instead of a reload: −21 MB;
  - one `meta` session per connection: −8;
  - pg, pg-cursor, mysql2 and ssh2 loaded on first use in the core: −8;
  - electron-updater loaded only when update checks can run: −5;
  - ASCII-only main/core bundles: −2;
  - a minified renderer: −4.

  A smaller V8 young generation (`--max-semi-space-size=1`, −7 MB) was dropped: PERF-3 looked worse with it.
  Details and the rest of the candidates are in `perf/MEMORY.md`.

- **Reproduce:** `pnpm build && pnpm perf -- --only PERF-2`. The per-process split is in the report JSON:
  `outcomes[].details[].footprintMbByType` and `mbByType` for the working set.
- **After WP 3.6 (items 7–8):** lazy formatter and dialogs: −6 MB of renderer, total about 188 MB in the probe.
  The composited layers turned out to be one painted screen at 2×: nothing to fix (perf/MEMORY.md).

## PERF-3: the first rows reach the screen about 250 ms after the driver delivers them

- **Budget:** ≤ 100 ms from the driver's first batch in the core to the first grid paint with rows (00 §6).
- **Measured:** median **246 ms**, p95 264 ms (the other pass: median 240 ms, runs 170–650 ms) on the
  1,000,000 × 20 query.
- **How:** the core records when the first rows arrive (test builds only,
  `packages/core/src/runtime/query/test-timings.ts`); the renderer's `grid-first-rows` mark is the paint.
- **Reproduce:** `pnpm build && pnpm perf -- --only PERF-3`.
- **Likely culprit (not yet profiled):** after the first batch the core sends `query.resultProgress` at once, but
  the renderer then asks for the rows with `results.rows` (`packages/app/src/shared/grid/result-row-source.ts`), and that request
  waits behind the core's event loop, which is busy appending the next batches of the same result (1,000 rows per
  batch, back to back). Sending the first page of rows with the first progress event, or yielding between batches
  in the runner, would take the round trip out of the path.
- **Owning WPs:** 1.6 (core query runner and results store), 2.3 (result row source).

- **Seen on 2026-10-13 (#62, phase 2):** PERF-3 is now bimodal. Within one 5-run pass the samples are either about
  25–60 ms or about 170–330 ms, so a pass's median lands on either side of the budget. Over 3 passes of the same code, 8 of 15 samples were slow. Worth a look by its owners: the fast half suggests the round trip described
  above no longer always happens.

## PERF-4: not measured yet

The table browser (WP 2.2) isn't on `main`, so the explorer's default action opens the DDL and PERF-4 reports
"skipped". It measures as soon as 2.2 merges; nothing to file.

## PERF-8: the export gap measured in WP 2.5a is not there at low load

WP 2.5a measured 8,060–13,197 rows/s exporting 1,000,000 × 10 rows to CSV from the Docker Postgres 14, with a raw
driver read of 8,387–25,689 rows/s, on a heavily loaded machine, and suspected the Postgres driver's read path.

- **Re-measured with PERF-8** (Postgres 18, packaged app, through `transfer.export`): median **197,433 rows/s**,
  p95 216,873 rows/s (the other pass: median 186,393 rows/s), four times the ≥ 50,000 budget.
- **Re-measured with the 2.5a test** (`pnpm test:integration -- transfer-export`, Postgres 14, load average 10):
  **222,392 rows/s** exported, with a raw driver read of 273,477 rows/s.
- **Conclusion:** the earlier numbers came from the loaded machine. Most of an export's time is still the driver's
  read (`packages/driver-postgres`), but nothing to file now; PERF-8 will catch a regression.
