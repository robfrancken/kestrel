# Raw Postgres plans

`EXPLAIN (FORMAT JSON, VERBOSE[, ANALYZE, BUFFERS])` output for the fixture queries of the WP 5.9 plan, one file per
server and query: `<server>-<query>[-analyze].txt`, the server's text as it came (`.txt`, so Prettier leaves it alone). `../../explain-normalize.test.ts` normalises each file and compares the result
with `../golden/<same name>.plan.golden`.

| Query   | SQL (on the conformance fixture's tables)                                                                                           |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `point` | `SELECT * FROM suite_customers WHERE id = 1`                                                                                        |
| `scan`  | `SELECT * FROM suite_big WHERE label = 'row 5'`                                                                                     |
| `join`  | `SELECT c.name, count(*) FROM suite_customers c JOIN suite_orders o ON o.customer_id = c.id GROUP BY c.name ORDER BY count(*) DESC` |
| `write` | `UPDATE suite_customers SET name = name WHERE id = 1` (plan only)                                                                   |
| `spill` | `SELECT * FROM suite_big ORDER BY label`, after `SET work_mem = '64kB'` (ANALYZE only)                                              |
| `never` | `SELECT * FROM suite_big WHERE id = 1 AND now() < '2000-01-01'`: the index scan under the one-time filter never runs (ANALYZE only) |

**The files here were written by hand**, in the layout and with the keys Postgres 14 and 18 print, because the Docker
test environment was down when the normaliser was built. Replace them with the servers' own output once it is up:

```sh
pnpm test:env:up
SUITE_CAPTURE_EXPLAIN=1 pnpm test:integration packages/driver-postgres/test/explain.integration.test.ts
pnpm test:unit packages/driver-postgres/test/explain-normalize.test.ts -u   # then review the golden/ diff
```

The integration test checks every plan from the real servers against `ExplainPlanSchema` either way.
