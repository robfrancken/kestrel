# Raw DuckDB plans

What `EXPLAIN (FORMAT JSON)` and `EXPLAIN (ANALYZE, FORMAT JSON)` gave for the fixture queries in `../support.ts`, on
the conformance fixture's tables (`../../setup-sql.ts`), one file per DuckDB version, query and kind:
`duckdb<major>.<minor>-<query>.txt` and `duckdb<major>.<minor>-<query>.analyze.txt`. Each file is the plan's JSON as
DuckDB wrote it (`.txt`, so Prettier leaves it alone). `../../explain-normalize.test.ts` normalises each file and
compares the result with `../golden/<same name>.plan.golden`.

They were captured from the driver's own engine (`@duckdb/node-api`) through `explainDuckdb`. An analysed plan's
timings change from run to run, so the files are captured once and kept. When an update brings a new DuckDB version,
capture its files and review the goldens:

```sh
SUITE_CAPTURE_EXPLAIN=1 pnpm test:unit packages/driver-duckdb/test/explain.test.ts
pnpm test:unit packages/driver-duckdb/test/explain-normalize.test.ts   # writes the new goldens; review them
```
