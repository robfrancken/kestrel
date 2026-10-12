# Performance budgets

The benchmarks for PERF-1 to PERF-9 (00 §6), measured as 04 §6 describes, with the runner, the gate and the
baselines (WP 3.3).

```bash
pnpm build && pnpm perf                    # every benchmark, 5 runs each
pnpm perf -- --only PERF-4,PERF-8          # some of them
pnpm perf -- --runs 1                      # one run each (a quick check, not a measurement)
pnpm perf:gate [results.json]              # gate a finished run again (new baselines or factors)
pnpm perf:baseline [--force]               # record this OS's baseline from the newest run
```

Each run writes `test-results/perf-results/<os>-<timestamp>.json` and `.md` (git-ignored; CI uploads them as
artifacts) and exits with 1 when the gate fails.

## The gate

- **Budget:** a median past budget × runner factor fails (÷ for minimums such as fps and rows/s). The factors are
  in `budgets.ts`; `FACTORS.md` records the data behind them.
- **Regression:** a median more than 15% worse than `perf/baselines/<os>.json` fails, unless the change is smaller
  than the metric's noise floor (`noise` in `budgets.ts`, an absolute amount).
- PERF-9 (installer size) is reported, never gated.
- The gate uses the median of the runs; the report also shows the p95 (nearest rank).

## Baselines

`pnpm perf:baseline` is the only thing that writes `perf/baselines/`, and nothing runs it automatically. It records
the medians of the newest run on this OS (or the results file you name), merged into the existing baseline so a
`--only` run updates just its own metrics. It refuses a run whose 1-minute load average, at its start or its end, was at or
above the CPU count (pass `--force` to override) and any run with an injected delay. Commit the file it writes.

## Environment

| Variable                   | Effect                                                                         |
| -------------------------- | ------------------------------------------------------------------------------ |
| `E2E_PACKAGED=1`           | Measure the packaged app (`pnpm package`) instead of the built one             |
| `E2E_POSTGRES_URL`         | The Postgres to use instead of the Docker `pg18` (as for the e2e suite)        |
| `PERF_REQUIRE=postgres`    | Fail, rather than skip, benchmarks whose requirements are missing (CI sets it) |
| `PERF_INJECT_DELAY_MS=500` | Add 500 ms to every millisecond metric: proves the gate fails a slowed build   |

The JSON report records the OS, the CPU, the load average at the start and end of the run, and the commit. On a
busy machine the numbers mean little: check `uptime` first.
