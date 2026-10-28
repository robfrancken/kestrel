# Amazon Redshift fixtures

Amazon Redshift can't run in Docker, so `@suite/driver-postgres`'s Redshift profile is tested on these files (WP 5.6
plan §2.7). It is a **preview, not checked against a live cluster** until PR 7 records them from one and runs
[CHECKLIST.md](CHECKLIST.md).

- **`catalog/<QUERY>.json`** holds the rows Redshift returns, as text, for each of `REDSHIFT_CATALOG_SQL`'s queries,
  by their parameters: `{ "source": …, "answers": [{ "params": […], "rows": […] }] }`. `catalog/SHOW.json` holds what
  each `SHOW TABLE`, `SHOW VIEW` and `SHOW PROCEDURE` returns.
- **`source`** is `docs` while a file was written by hand from the AWS column documentation, and
  `recorded <date> <version()>` once the recorder wrote it.
- `packages/driver-postgres/test/redshift/fake-catalog.ts` answers the introspector from them, and fails a query that has
  no fixture.

**Recording** (by hand only, against the maintainer's cluster): see the top of
`packages/driver-postgres/test/redshift/record.ts`, and [CHECKLIST.md](CHECKLIST.md). The recorder keeps only its scratch
schema's rows and built-in ones, writes the endpoint as `example.redshift.amazonaws.com`, and prints error codes only.
`packages/driver-postgres/test/redshift/record.test.ts` fails on any file here that holds an ARN, an account id, another
AWS host name or an IAM user name.
