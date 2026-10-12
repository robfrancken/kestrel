# Runner factors

CI thresholds are the 00 §6 budgets × these factors (÷ for minimums: fps, rows/s). The values live in
`perf/budgets.ts` (`FACTORS`).

| OS      | Factor | Status                                    |
| ------- | ------ | ----------------------------------------- |
| macOS   | 1.0    | **provisional**: the 04 §6 starting value |
| Linux   | 1.25   | **provisional**: the 04 §6 starting value |
| Windows | 1.5    | **provisional**: the 04 §6 starting value |

## Why they are still provisional

WP 3.3 acceptance criterion 3 asks for the factors to be tuned from the first week of nightly runs on GitHub's
runners, and recorded here with that data. GitHub Actions is turned off on this repository for now, so there is no
nightly data yet. Until there is, the gate uses the 04 §6 starting factors.

## How to tune them

1. Let `perf.yml` run nightly for a week, on all three OSes.
2. For each OS and gated metric, take the median of the nightly medians, and divide it by the macOS reference
   median for the same metric (inverted for fps and rows/s).
3. Set each OS's factor to the largest such ratio, rounded up to the next 0.05, so that a build at the macOS
   reference speed passes on every runner.
4. Record the table of nightly medians, the ratios and the chosen factors below, with the dates and commits of the
   runs, and update `FACTORS` in `perf/budgets.ts` in the same PR.

## Data

None yet (no nightly runs). `baselines/macos.json` comes from one local run on the reference M1, recorded with
`--force` because other work raised the load during it (7.0 at the start, 18.3 at the end); its numbers match an
earlier pass within about 8%. Re-record it on a quiet machine when one is available.
