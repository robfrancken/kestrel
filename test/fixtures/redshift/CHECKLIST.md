# Amazon Redshift: the live check (WP 5.6 PR 7)

Amazon Redshift is a **preview, not checked against a live cluster** until this checklist has been run once against a
real cluster and its results pasted into PR 7. Run it on the maintainer's own AWS account only (plan Q10): a Redshift
Serverless workgroup at the smallest base capacity, for about an hour, deleted afterwards. The coordinator never creates
AWS resources.

Use a database user with CREATE on a scratch schema. Never paste an endpoint, an account id, an ARN or a user name into
the results: write `<endpoint>` and `<user>` instead.

## Record the fixtures first

```sh
read -rs SUITE_REDSHIFT_PASSWORD && export SUITE_REDSHIFT_PASSWORD   # typed, never echoed or kept in the history
SUITE_REDSHIFT_RECORD=1 SUITE_REDSHIFT_URL='redshift://<user>@<endpoint>:5439/dev' \
  pnpm test:unit packages/driver-postgres/test/redshift/record.live.test.ts
unset SUITE_REDSHIFT_PASSWORD
pnpm test:unit packages/driver-postgres/test/redshift   # then fix what the recorded rows change
```

The recorder runs only with `SUITE_REDSHIFT_RECORD=1`, never under CI. It refuses a URL with a password in it, keeps only the scratch schema's rows and built-in ones, writes the
endpoint as `example.redshift.amazonaws.com`, and prints error codes only. `test/redshift/record.test.ts` fails on any
fixture holding an ARN, an account id, another AWS host name or an IAM user name.

## Checks

For each one, write the result (pass, fail and what happened) beside it.

**Connecting**

- [ ] Connect with the Amazon Redshift engine and the default TLS mode, `verify-full`. The connection header says
      `Redshift 1.0.<build>`.
- [ ] A new connection made in the form, with the Amazon Redshift engine picked, defaults to TLS mode `verify-full`.
- [ ] TLS mode `disable` to the cluster's endpoint is refused before connecting: "Amazon Redshift connections without
      TLS go only to a server on this computer."
- [ ] Connect the same cluster with the **PostgreSQL** engine. Either it fails at the startup packet with the hint
      "For Amazon Redshift, choose the Amazon Redshift engine", or detection refuses it with the same hint. Note which,
      and the error's code: this answers whether Redshift takes `options` in the startup packet.
- [ ] Connect a real PostgreSQL server with the **Amazon Redshift** engine: refused with "This server isn't Amazon
      Redshift. Choose the PostgreSQL engine."
- [ ] `SHOW standard_conforming_strings` and `SELECT 'a\\b'`, `SELECT E'a'`: note what each returns (Q8).

**Browsing and editing**

- [ ] Browse a 100,000-row table to its end: the grid streams it in batches (node-postgres #2055). If it fails, PR 7 adds
      a whole-result path with a row cap.
- [ ] Edit a row and insert one: both commit, and the grid reloads the page (no `RETURNING`).
- [ ] The Info tab of a table with a dist key and a compound sort key, and of an interleaved one: distribution style,
      distribution key, sort key, and "Not enforced" constraints.
- [ ] DDL of a table, a view and a procedure, from `SHOW TABLE`, `SHOW VIEW` and `SHOW PROCEDURE`.
- [ ] SUPER, VARBYTE and GEOMETRY values show as JSON, bytes and named text.
- [ ] A structure change Redshift can make (a longer VARCHAR) runs; one it can't (SET NOT NULL) is refused before
      anything runs, naming Redshift.
- [ ] CSV import with "skip bad rows" in one transaction is refused before any row is sent (no savepoints).

**Statements**

- [ ] Cancel a long query (`SELECT count(*) FROM big a, big b`): it stops within 1 s.
- [ ] A statement timeout of 2 s stops the same query.
- [ ] Plans: the plan tab shows the estimated tree; Analyze isn't offered.
- [ ] A multi-statement string sent with the extended protocol (`SELECT 1; SELECT 2` as one Parse) is refused by the
      server.

**Strings and the gate (Q8, review of #438)**

- [ ] `SELECT 'a\' || '; DELETE FROM t; --'`: note whether Redshift reads one statement or two. The gate asks for
      confirmation either way (`ambiguousSql`).
- [ ] `SELECT E'a\'; DELETE FROM t; --'`, in a scratch table `t` with rows: note whether `E'…'` exists, whether the
      backslash escapes, and whether any row was deleted. The gate already treats it as `ambiguousSql`.

**Read-only (change 1)**

- [ ] `BEGIN READ ONLY; INSERT INTO t VALUES (1)`: note whether the INSERT is refused.
- [ ] `SET default_transaction_read_only = on`, then an INSERT: note whether the setting exists and is enforced.
- [ ] `SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY`, then `INSERT INTO t VALUES (1)`: note whether the INSERT is
      refused. If it is, a follow-up gives `readOnlyStatements('redshift')` this statement; until then it is `null`, and
      Redshift's read-only is the gate's alone.

## After the check

- Remove the preview note from the engine picker and the docs (PR 7, Task 7.1).
- Ask the coordinator to change 00 §3's label and to close WP 5.6 on acceptance 2.
