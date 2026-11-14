# Raw Redshift plans

`EXPLAIN` output, one row of the `QUERY PLAN` column per line, as Redshift sends it (`.txt`, so Prettier leaves it
alone). `../../explain.test.ts` normalises each file and compares the result with `../golden/<same name>.plan.golden`.

**These were written by hand from the AWS documentation** (the `EXPLAIN` page's examples), in the indentation
Redshift prints, because there is no cluster to record from until PR 7. The recorder (`../../record.ts`) adds the
fixture queries' plans from a real cluster, as `recorded-<query>.txt`:

| File                       | From                                                                          |
| -------------------------- | ----------------------------------------------------------------------------- |
| `docs-hash-join.txt`       | The page's first example: EVENT joined to VENUE, `XN Hash Join DS_DIST_OUTER` |
| `docs-rls-secure-scan.txt` | The RLS example: `XN Hash Join DS_DIST_ALL_NONE` over an `XN RLS SecureScan`  |
| `docs-seq-scan.txt`        | The CREATE TABLE AS example: `XN Seq Scan on venue` with a filter             |
