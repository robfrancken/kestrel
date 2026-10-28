# Raw SQL Server showplans

Showplan XML for the normaliser's tests (`../../explain-normalize.test.ts`), which normalises each file and compares
the result with `../golden/<same name>.plan.golden`. `-actual` files are `SET STATISTICS XML ON` output; the others
`SET SHOWPLAN_XML ON`.

| File                    | What it covers                                                                   |
| ----------------------- | -------------------------------------------------------------------------------- |
| `scan.xml`              | a clustered index scan (`fullScan: true`)                                        |
| `scan-actual.xml`       | the same, actual, with counters from two threads (rows, loops, time and buffers) |
| `seek-lookup.xml`       | an index seek and a key lookup under nested loops (`fullScan: false`)            |
| `hash-spill-actual.xml` | a hash join with spill warnings (`spilled: true`)                                |
| `batch.xml`             | a two-statement batch (a `Batch` root), one of them without a plan               |

**The files here were written by hand**, to SQL Server 2022's showplan schema (`showplanxml.xsd`, version 1.564),
because the Docker test environment was down when the normaliser was built. `../../explain.integration.test.ts`
captures the server's own plans in the dev run; replace these with them once it is up.
