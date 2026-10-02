# @freetable/sql-tools

SQL splitting, classification, formatting and tokenizing for every FreeTable dialect. The package is browser-safe (no Node built-ins), so the renderer, the core and the drivers can all use it.

## Status

WP 0.2 published this API with simple placeholder internals. WP 1.4 replaces the internals without changing the API, and `src/__tests__/api.test.ts` pins that API. The other tests cover the placeholder, and WP 1.4 may rewrite them around its own test corpus.

The placeholders' limits:

- **Splitting.** The splitter cuts on `;` outside strings, quoted identifiers, comments and Postgres dollar quotes. It doesn't handle the MySQL `DELIMITER` directive, `BEGIN … END` bodies or nested block comments. A dollar quote is only recognised when it is not directly preceded by an identifier character, which matches PostgreSQL: `AS $$ … $$` works, `AS$$ … $$` does not (PostgreSQL rejects it too, because `$` continues the identifier).
- **Classification.** The classifier looks only at the first keyword, plus the destructive checks below. Statements it can't place are `unknown`, which the safety gate treats as writes. For example, `SELECT … INTO` is classified as `unknown`. For `destructive` it errs the other way, which is the dangerous direction: a modifying CTE (`WITH … AS (DELETE …)` or `… AS (UPDATE …)`) is classified by its leading keyword, and the inner `DELETE`/`UPDATE` — nested inside the CTE's own parens — is not examined for a missing `WHERE`, so it comes back `destructive: false`. WP 1.6 and 2.6 must not treat `destructive: false` as authoritative until WP 1.4 lands.
- **Streaming.** The stream keeps the current unfinished statement in memory and re-reads it on every push. `push()` after `end()` throws an `FtError` with code `INTERNAL`. Because the buffer is sliced at every top-level `;`, the cost is O(n²) in the length of a _single_ statement — not of the file — since a long statement spread across many small pushes gets re-tokenized from its start each time; splitting the file into statements first keeps this cheap.

## API

```ts
type SqlDialect = 'postgres' | 'mysql' | 'mariadb' | 'sqlite' | 'generic';
interface StatementRange { start: number; end: number; text: string } // end exclusive; excludes the delimiter

splitStatements(sql, dialect): StatementRange[];
statementAt(sql, offset, dialect): StatementRange | null;
createStatementStream(dialect): { push(chunk): StatementRange[]; end(): StatementRange[] };
classify(statement, dialect): Classification; // from @freetable/contracts
formatSql(sql, dialect, { keywordCase: 'upper' | 'lower' | 'preserve', indent }): string;
quoteIdentifier(name, dialect): string;
tokenize(sql, dialect): Token[];
```

- **`splitStatements`.** A range starts at the statement's first token that is not whitespace or a comment, and ends before trailing whitespace and the delimiter. A comment after a `;` on the same line belongs to no statement. Statements that are only whitespace or comments are dropped.
- **`statementAt`.** Returns the statement whose range, including its delimiter, contains the offset. Otherwise, if the statement ends on the cursor's line and only whitespace or comments follow it there, returns that statement. Otherwise returns `null` — including when the caret sits on a blank line, or on a line of its own right after a statement. A caller that wants a statement to run from any caret position (WP 1.10's "run statement" keybinding) needs a fallback for `null`, not just a dead keybinding.
- **`createStatementStream`.** Splits a script that arrives in chunks. Offsets are absolute across chunks, and the result equals `splitStatements` on the whole text.
- **`classify`.** Returns the kind (`read`, `write`, `ddl`, `transaction`, `session` or `unknown`), whether the statement is destructive, and the reasons:
  - `drop`: `DROP`.
  - `truncate`: `TRUNCATE`.
  - `alterDrop`: `ALTER … DROP`.
  - `missingWhere`: `UPDATE` or `DELETE` without `WHERE`.
  - `deleteAll`: `DELETE` without `WHERE`, which also gets `missingWhere`.
  - `disablesReadOnly`: a statement that turns off read-only mode.
  - `unknownStatement`: an unrecognised statement. This reason alone doesn't make it destructive.
- **`formatSql`.** Wraps `sql-formatter` and keeps comments. It throws an `FtError` with code `INVALID_INPUT` when the formatter can't parse the input. The message doesn't quote the SQL.
- **`quoteIdentifier`.** Uses double quotes for Postgres, SQLite and generic SQL, and backticks for MySQL and MariaDB. Quote characters inside the name are doubled.
- **`tokenize`.** Returns tokens that cover the input exactly, with no gaps or overlaps.
