# Raw SQLite plans

The rows `EXPLAIN QUERY PLAN` gives for the fixture queries in `../support.ts`, on the conformance fixture's tables,
one file per SQLite version and query: `sqlite<major>.<minor>-<query>.txt`. Each row is `[id, parent, notused, detail]`,
as the driver's session returns it, in JSON (`.txt`, so Prettier leaves it alone). `../../explain-normalize.test.ts`
normalises each file and compares the result with `../golden/<same name>.plan.golden`.

They were captured from the driver's own engine (better-sqlite3's SQLite) through `queryPlanCells`, and
`../../explain.test.ts` checks that this engine still gives the same rows. When a better-sqlite3 update brings a new
SQLite version, capture its files and review the goldens:

```sh
SUITE_CAPTURE_EXPLAIN=1 pnpm test:unit packages/driver-sqlite/test/explain.test.ts
pnpm test:unit packages/driver-sqlite/test/explain-normalize.test.ts   # writes the new goldens; review them
```
