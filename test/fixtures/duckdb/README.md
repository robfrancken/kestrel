# DuckDB fixtures (WP 5.4)

Small data files that the DuckDB driver opens as a table: the same three people as CSV, TSV, a JSON array and
newline-delimited JSON. The driver's tests write their Parquet and `.duckdb` files at run time
(`packages/driver-duckdb/test/support.ts`), so no binary file, and no DuckDB storage version, is checked in. The e2e
spec opens `people.csv` through Quick connect.
