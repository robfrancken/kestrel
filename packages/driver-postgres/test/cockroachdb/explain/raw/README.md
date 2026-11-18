# Raw CockroachDB plans

`EXPLAIN (VERBOSE)` and `EXPLAIN ANALYZE (VERBOSE)` output, one row of the `info` column per line, as the server
sends it (`.txt`, so Prettier leaves it alone). A name ending in `-analyze.txt` is an analysed plan.
`../../explain.test.ts` normalises each file and compares the result with `../golden/<same name>.plan.golden`.

**The first two were written by hand**, because the Docker test environment was down when the parser was built:

| File                     | From                                                                                                                                                                                                 |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `testdata-sort.txt`      | CockroachDB's own `EXPLAIN (VERBOSE) SELECT * FROM tc WHERE a = 10 ORDER BY b` (`pkg/sql/opt/exec/execbuilder/testdata/explain`, v25.4.0); the test file's `·` row is the empty row the server sends |
| `docs-group-analyze.txt` | The first `EXPLAIN ANALYZE` example of CockroachDB's v25.4 docs, without the shell's two-space margin                                                                                                |

The dev run adds the test node's own plans of the fixture queries (`cockroachdb-<query>[-analyze].txt`):

```sh
pnpm test:env:up
SUITE_CAPTURE_EXPLAIN=1 pnpm test:integration packages/driver-postgres/test/cockroachdb/explain.integration.test.ts
pnpm test:unit packages/driver-postgres/test/cockroachdb/explain.test.ts -u   # then review the golden/ diff
```
