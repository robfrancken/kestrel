# sql-tools test corpus

`corpus.test.ts` runs every case here through `splitStatements`, `statementAt` and `classify`; `stream.property.test.ts` feeds every `.sql` file through `createStatementStream` in random chunks and compares the result with the one-shot split. There's one folder per dialect (`postgres`, `mysql`, `mariadb`, `sqlite`, `generic`, `duckdb`, `sqlserver`, `cockroachdb`, `redshift`), and the folder decides the dialect.

## Two kinds of file

**Whole files** (`<name>.sql` + `<name>.expected.json`) are real scripts: dumps and the fixture scripts they were made from. The expectation pins every statement's `start`, `end` and `text`:

```json
{ "source": "how the expectation was produced", "statements": [{ "start": 0, "end": 8, "text": "SELECT 1" }] }
```

**Cases files** (`<topic>.cases.sql` + `<topic>.cases.expected.json`) hold many small cases. Each starts with a marker line, and its SQL runs to the next marker (without the final newline). Lines before the first marker are a header and belong to no case.

```sql
-- @case: semicolon in a string
SELECT ';' AS a; SELECT 2
```

The expectation is keyed by case name. Every field is optional:

```json
{
  "semicolon in a string": {
    "statements": ["SELECT ';' AS a", "SELECT 2"],
    "classify": [
      { "kind": "read", "returnsRows": true },
      { "kind": "read", "returnsRows": true }
    ],
    "at": [
      { "after": "AS a;", "text": "SELECT ';' AS a" },
      { "offset": 0, "text": "SELECT ';' AS a" }
    ]
  }
}
```

- `statements`: the statement texts. Leave it out when the case is a single statement: it then defaults to the case's text, trimmed, without a final `;`.
- `classify`: one expectation per statement: `kind`, `reasons` (default `[]`) and `returnsRows` (default `false`). `destructive` is checked too: it's true when there's a reason other than `unknownStatement` (spec 02 §2.8).
- `at`: `statementAt` probes. The cursor is at `offset`, right after the first occurrence of `after`, or right before the first occurrence of `before`; `text` is the expected statement, or `null`.
- `sql`: replaces the case's text, for input a `.sql` file can't hold as it is (a missing final newline, `\r\n`).
- `knownFailure`: a reason. The harness then expects the case to fail, so fixing the code turns it red until the field is removed.

Every case also checks that each range is an exact slice of the input, in order, without surrounding whitespace, and that `statementAt` at the range's end returns it.

## Adding a case

1. Add a `-- @case: <name>` block to the right `.cases.sql` file (or a new `<topic>.cases.sql`). Names are unique within a file.
2. Add its expectation under the same name. Write it by hand from what the engine does, never by copying the current output.
3. Run `pnpm vitest run packages/sql-tools`.

## Regenerating the dumps

The dumps were made once from the Docker test environment (`pnpm test:env:up`) and are committed, so tests never need Docker. Their expectations come from each engine's own client rather than from this package: the statements `psql -L` logged as sent, the statements `mysql -vvv --comments` echoed (leading comments and the delimiter removed), and SQLite's `complete_statement` fed line by line. To regenerate, load `<dialect>/fixture-script.sql` into an empty database and dump it:

```bash
pg_dump -U postgres <db>                                                             # postgres/pg_dump.sql
mysqldump -uroot --default-character-set=utf8mb4 --routines --triggers --events --skip-dump-date <db>   # mysql/mysqldump.sql (MySQL 8.0)
mariadb-dump -uroot --default-character-set=utf8mb4 --routines --triggers --events --skip-dump-date <db> # mariadb/mariadb-dump.sql (MariaDB 11.8)
sqlite3 <file> .dump                                                                  # sqlite/sqlite-dump.sql
```

Load the MySQL fixture with `mysql --comments`, or the client strips the comments inside routine bodies.
