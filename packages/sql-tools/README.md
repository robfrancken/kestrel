# @suite/sql-tools

SQL splitting, classification, formatting and tokenizing for every Kestrel dialect. The package is browser-safe (no Node built-ins), so the renderer, the core and the drivers can all use it.

## Status

WP 1.4 replaced WP 0.2's placeholder internals without changing the API; `src/__tests__/api.test.ts` pins that API. One incremental lexer (`src/lexer.ts`) sits under `tokenize`, the splitter, the stream and the classifier, so they agree on where strings, comments and statements end.

## Dialect rules

Each dialect is one file in `src/dialects/`: a `DialectRules` object that overrides `generic` (or the dialect it is built on, as MariaDB is on MySQL and DuckDB on Postgres) and is listed in `RULES`. The lexer, splitter, classifier, quoting, startup rule and formatter read its flags and never test the dialect itself; `test/dialect-rules.test.ts` keeps it that way. Adding a dialect means adding its `SqlDialect` value, one file here and its `RULES` entry.

|                    | Postgres                                                                           | MySQL / MariaDB                                                        | SQLite                                                | Generic          | SQL Server                                                                                            |
| ------------------ | ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ----------------------------------------------------- | ---------------- | ----------------------------------------------------------------------------------------------------- |
| Strings            | `'…'` (backslash literal), `E'…'` (backslash escapes), `$$…$$`, `$tag$…$tag$`      | `'…'` and `"…"`, backslash escapes on                                  | `'…'`                                                 | `'…'`            | `'…'`, `N'…'`                                                                                         |
| Quoted identifiers | `"…"`                                                                              | `` `…` ``                                                              | `"…"`, `` `…` ``, `[…]`                               | `"…"`, `` `…` `` | `[…]`, `"…"`, `` `…` ``                                                                               |
| Comments           | `--`, nested `/* */`                                                               | `-- ` (needs whitespace after it), `#`, `/* */`                        | `--`, `/* */`                                         | `--`, `/* */`    | `--`, nested `/* */`                                                                                  |
| Statement ends     | `;` outside parentheses and `BEGIN ATOMIC … END`                                   | the active delimiter (`DELIMITER`)                                     | `;` outside `CREATE TRIGGER … BEGIN … END`            | `;`              | a `GO` line (pieces are batches; `GO <count>` is a piece of its own); `;` ends a statement inside one |
| Query parameters   | `$1`, `:name` (not inside `[…]`), `?` (not between two operands: jsonb), `${name}` | `?`, `:name` (not a label), `$1`, `${name}`; `@var` is a user variable | `?`, `?3`, `:name`, `@name`, `$name`, `$1`, `${name}` | as SQLite        | `?`, `?3`, `:name`; `@var`, `@@var`, `#temp` and `$action` are names, `$1.50` is money                |

- **Ranges.** A range starts at the statement's first token that is not whitespace or a comment, and ends after its last token that isn't whitespace, before the delimiter. Statements that are only whitespace or comments are dropped.
- **MySQL `DELIMITER`.** The directive line belongs to no statement; statements then end with the active delimiter, even right after a word (`END$$`). A routine written without `DELIMITER` splits at each `;`, as the mysql client would.
- **MySQL executable comments.** `/*!50003 … */` (and MariaDB's `/*M!100100 … */`) are code: the markers are `other` tokens and their content is lexed and classified as SQL.
- **psql.** A meta-command line at a statement's start (`\connect db`, pg_dump's `\restrict …`) is a statement of its own, so nothing is silently dropped: it classifies as `unknown`, and an importer can recognise and skip it. The data lines after `COPY … FROM STDIN;`, up to `\.`, belong to no statement.
- **SQL Server.** A script splits into batches at `GO` lines: a line whose only content is `GO` (any case, then an optional `--` comment), outside strings, quoted names and block comments. The `GO` line belongs to no piece; `GO <count>` is a piece of its own, which the driver refuses. A `;` never ends a piece, so `splitStatements` returns batches; `countStatements` counts the statements inside them. A stream fails with `INVALID_INPUT` as soon as the piece it holds passes 64 MB (UTF-16), the most the driver sends, without reading on.
- **Stream.** `createStatementStream` reads each chunk once and keeps only the unfinished statement (or the unfinished token between statements), so memory is bounded by the largest statement. Its result equals `splitStatements` on the whole text for any chunking. `push()` after `end()` throws a `SuiteError` with code `INTERNAL`.

## Data-modifying statements and their classification

The classifier never returns `read` for any of these (acceptance criterion 5; `src/__tests__/classify.test.ts` and the corpus classifier cases check each form):

| Form                                                                                                                                                                                                                 | Kind                 | Reasons                                                                                                                                                                     |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `INSERT`, `REPLACE`, `MERGE` (any dialect), `INSERT OR REPLACE` (SQLite)                                                                                                                                             | write                |                                                                                                                                                                             |
| `UPDATE` / `DELETE`                                                                                                                                                                                                  | write                | `missingWhere` (+ `deleteAll` for `DELETE`) without a `WHERE` of their own, or with a trivially true one (`TRUE`, `1`, `1 = 1`, `'x' = 'x'`, or an `OR` with such a branch) |
| A data-modifying CTE: `WITH x AS (INSERT/UPDATE/DELETE/MERGE …) …`, or a CTE followed by one                                                                                                                         | write                | the inner statement's reasons                                                                                                                                               |
| `EXPLAIN ANALYZE <statement>` (Postgres, MySQL)                                                                                                                                                                      | the statement's kind | its reasons; plain `EXPLAIN`, and SQLite's, is `read`                                                                                                                       |
| `SELECT … INTO table` (Postgres, generic)                                                                                                                                                                            | ddl                  |                                                                                                                                                                             |
| `SELECT … INTO OUTFILE / DUMPFILE` (MySQL)                                                                                                                                                                           | write                |                                                                                                                                                                             |
| `SELECT … INTO @var` (MySQL)                                                                                                                                                                                         | session              |                                                                                                                                                                             |
| `SELECT` calling `nextval`, `setval`, `pg_terminate_backend`, `pg_cancel_backend`, `lo_*`, `dblink_exec` … (Postgres) or `load_extension` (SQLite)                                                                   | unknown              | `unknownStatement`                                                                                                                                                          |
| `COPY … FROM` (file, `STDIN`, `PROGRAM`), `COPY … TO` a file or program                                                                                                                                              | write                | (`COPY … TO STDOUT` is `read`)                                                                                                                                              |
| `LOAD DATA`, `LOAD XML`                                                                                                                                                                                              | write                |                                                                                                                                                                             |
| `VACUUM` (incl. `VACUUM INTO`), `ANALYZE`, `REINDEX`, `CLUSTER`, `REFRESH MATERIALIZED VIEW`, `LOCK`, `UNLOCK TABLES`, `OPTIMIZE`, `REPAIR`                                                                          | write                |                                                                                                                                                                             |
| `PRAGMA optimize / incremental_vacuum / wal_checkpoint`, and setting a pragma stored in the file (`user_version`, `application_id`, `schema_version`, `journal_mode`, `auto_vacuum`, `page_size`, `writable_schema`) | write                |                                                                                                                                                                             |
| `CREATE`, `ALTER`, `DROP`, `TRUNCATE`, `RENAME`, `COMMENT ON`, `GRANT`, `REVOKE`, MySQL `SET PASSWORD`                                                                                                               | ddl                  | `drop`, `truncate` (also `ALTER … TRUNCATE PARTITION`), `alterDrop` for any `ALTER … DROP …`                                                                                |
| `CALL`, `DO`, `EXEC`/`EXECUTE`, `PREPARE`, unlisted pragmas, psql meta-commands, anything unrecognised                                                                                                               | unknown              | `unknownStatement`                                                                                                                                                          |

Statements that turn read-only off get `disablesReadOnly` whatever their kind: `SET`/`ALTER … SET` of `default_transaction_read_only`, `transaction_read_only`, `tx_read_only`, `read_only`, `super_read_only` to off, false, 0, no or `DEFAULT`; `RESET ALL` or `RESET` of one of those; `… READ WRITE` (`SET TRANSACTION`, `SET SESSION CHARACTERISTICS`, `BEGIN`, `START TRANSACTION`); `PRAGMA query_only = OFF`; and `set_config('default_transaction_read_only', 'off', …)`.

Two more rules keep it from being fooled: text holding several statements (a MySQL script under `DELIMITER`, a multi-statement string) has each statement classified and the riskiest result wins; and a MySQL/MariaDB executable comment (`/*!99999 … */`) is classified both as code and as a plain comment (what an older server sees), keeping the riskier reading. Postgres dollar-quote tags and identifiers follow the server's rules (any non-ASCII character, no length limit), so a tag the server accepts can't hide a statement.

The classifier can't see inside user-defined functions or procedures: a plain `SELECT f()` is `read` even if `f` writes. That is why `CALL`, `DO` and `EXECUTE` are `unknown`.

## Testing

- `pnpm vitest run packages/sql-tools`: unit tests, the corpus (`test/corpus`, see its README; at least 300 cases, including real `pg_dump`, `mysqldump`, `mariadb-dump` and SQLite `.dump` output), the query-parameter corpus (`test/params-cases.ts`, at least 100 cases), and the stream property test.
- `SUITE_BENCH=1 pnpm vitest run packages/sql-tools/test/stream.bench.test.ts`: streams a 1 GB generated dump (≥ 50 MB/s, < 64 MB of heap), splits 1 MB (< 100 ms) and classifies 10,000 statements (< 200 ms), measured in CPU time.
- `pnpm --filter @suite/sql-tools test:coverage`: requires 100% branch coverage of `src/classify.ts`.

## Library decision (WP 1.4)

WP 1.4 ran the corpus (`test/corpus`, at the time 8 real files and 63 small cases) through two permissive libraries before keeping its own tokenizer. Neither passes, so neither is used:

| Library                        | Licence | Size (min + gzip) | Corpus  | Where it fails                                                                                                                                                          |
| ------------------------------ | ------- | ----------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sql-query-identifier` 3.2.0   | MIT     | 8.6 KB            | 60 / 71 | All four dumps; MySQL `DELIMITER`; backslash escapes in MySQL strings and Postgres `E''` strings; SQLite `[…]` identifiers and trigger bodies                           |
| `dbgate-query-splitter` 4.12.0 | MIT     | 4.0 KB            | 62 / 71 | psql `COPY … FROM stdin` data and meta-commands; `BEGIN ATOMIC`; `E''` strings; MySQL `#` comments; MariaDB's sandbox line; SQLite `[…]` identifiers and trigger bodies |

Either would need patching in the places that matter most for safety, and `sql-query-identifier`'s classification is coarser than spec 02 §2.8 (no destructive reasons, no data-modifying CTEs), so the package keeps one tokenizer that the splitter, the classifier and the editor share.

## API

```ts
type SqlDialect = 'postgres' | 'mysql' | 'mariadb' | 'sqlite' | 'generic' | 'duckdb' | 'sqlserver';
interface StatementRange { start: number; end: number; text: string } // end exclusive; excludes the delimiter

splitStatements(sql, dialect): StatementRange[];
statementAt(sql, offset, dialect): StatementRange | null;
createStatementStream(dialect): { push(chunk): StatementRange[]; end(): StatementRange[] };
classify(statement, dialect): Classification; // from @suite/contracts
formatSql(sql, dialect, { keywordCase: 'upper' | 'lower' | 'preserve', indent }): string;
quoteIdentifier(name, dialect): string;
tokenize(sql, dialect): Token[];
// WP 5.9, from @suite/sql-editor:
quoteName(name, dialect): string;
unquoteIdentifier(text): string;
isClosedIdentifier(text): boolean;
interface TableSource { schema: string | null; table: string; alias: string | null }
resolveSources(sql, dialect): TableSource[];
// WP 5.7, the dialect an engine writes where no driver is at hand (the app, the core's fallback, the mock):
dialectOfEngine(engine): SqlDialect; // a dialect's own engine id → itself; 'libsql' → 'sqlite'; anything else → 'generic'
// WP 5.15, charts from results (shared by the core, the mock and the app):
roleOf(column): 'time' | 'number' | 'category' | 'none';
axisOf(type, x: column | null): ChartAxis;
chartProblem(columns, chart): { reason, column? } | null;
chartProblemError(problem): SuiteError; // INVALID_INPUT, data { reason, column? }
toNumber(cell): number | null; toTime(cell): number | null; toCategory(cell): string | null;
newTallies(series): Tally[]; addRow(tallies, cells, aggregates): boolean; tallyValue(tally, aggregate): number | null;
pointsPerSeries(series): number; // CHART_POINTS_MAX shared among the series
// WP 5.13, query parameters:
findParameters(sql, dialect, styles = PARAMETER_STYLES): FoundParameter[];
substituteParameters(statement, found, replace: (parameter, index) => string): { sql: string; originalOffset(offset): number };
```

- **`splitStatements`.** Splits by the dialect rules above. A comment after a `;` on the same line belongs to no statement.
- **`statementAt`.** Returns the statement whose range, including its delimiter, contains the offset. Otherwise, if the statement ends on the cursor's line and only whitespace or comments follow it there, returns that statement. Otherwise returns `null` — including when the caret sits on a blank line, or on a line of its own right after a statement. A caller that wants a statement to run from any caret position (WP 1.10's "run statement" keybinding) needs a fallback for `null`, not just a dead keybinding.
- **`createStatementStream`.** Splits a script that arrives in chunks (SQL files, restores). Offsets are absolute across chunks, and the result equals `splitStatements` on the whole text.
- **`classify`.** Returns the kind (`read`, `write`, `ddl`, `transaction`, `session` or `unknown`), whether the statement is destructive, and the reasons:
  - `drop`: `DROP`, and DuckDB's `CREATE OR REPLACE [TEMP] TABLE`, which replaces the table's rows.
  - `truncate`: `TRUNCATE`.
  - `alterDrop`: `ALTER … DROP`.
  - `missingWhere`: `UPDATE` or `DELETE` without `WHERE`, or with a trivially true one.
  - `deleteAll`: the same for `DELETE`, which also gets `missingWhere`.
  - `disablesReadOnly`: a statement that turns off read-only mode.
  - `unknownStatement`: an unrecognised statement. This reason alone doesn't make it destructive.

  DuckDB's `FROM t` (FROM-first), `SUMMARIZE`, `PIVOT` and `UNPIVOT` are reads. DuckDB refuses `SELECT … INTO`, so an `INTO` there (`UNPIVOT … INTO NAME k`) is part of the query. Its `EXPLAIN` classifies as the statement right after `EXPLAIN [ANALYZE] [(options)]` when any `ANALYZE` option is given, whatever its value (DuckDB runs it), and as a read otherwise. Table functions that change the instance (`checkpoint()`, `enable_peg_parser()`, `enable_logging()` …) make a query `unknown`. DuckDB's parser reads U+00A0, U+2000–U+200B, U+202F, U+205F, U+3000 and U+FEFF as spaces, so its lexer does too.

- **`opensFiles`.** Whether SQL names a file it opens or writes, or an extension it installs or loads; the safety gate refuses it at every level, from every origin. SQLite: `ATTACH` and `VACUUM INTO` (not `EXPLAIN ATTACH`, which SQLite only compiles). DuckDB: `ATTACH`, `COPY`, `EXPORT DATABASE`, `IMPORT DATABASE`, `INSTALL`, `FORCE INSTALL`, `LOAD`, `UPDATE EXTENSIONS`, `PRAGMA import_database` and `PRAGMA copy_database`, also behind `EXPLAIN` (whose `ANALYZE` runs them) and `PREPARE name AS`. File reads inside a query (`read_csv('…')`) are left to the DuckDB driver, which turns the engine's external access off.
- **`formatSql`.** Wraps `sql-formatter` with the dialect's language, keyword case and indent. It throws a `SuiteError` with code `INVALID_INPUT` when the formatter can't parse the input, and also when the output wouldn't be the same SQL: different statements, a changed token or a lost comment (`sql-formatter` turns a MySQL `DELIMITER //` script into `/ /`). The message doesn't quote the SQL.
- **`quoteIdentifier`.** Always quotes (spec 02 §7.5): double quotes for Postgres, SQLite and generic SQL, backticks for MySQL and MariaDB, brackets for SQL Server. Closing quote characters inside the name are doubled (`[a]]b]`); a NUL character is refused with `INVALID_INPUT`.
- **`quoteName`.** Quotes only when it must, for names a person reads (the editor's completions): a name the dialect can't read back bare (`bareName`: a space, a leading digit, upper case on Postgres) or one of its `reservedWords`. Otherwise `quoteIdentifier`.
- **`unquoteIdentifier` and `isClosedIdentifier`.** A name's text without its quotes (`"a""b"` → `a"b`, `` `x` `` → `x`, `[x]` → `x`); a quoted name still being typed keeps what it has. `isClosedIdentifier` says whether its closing quote is there.
- **`resolveSources`.** The tables after `FROM` (comma lists included), `JOIN`, `UPDATE` and `INTO`, in order, with their schema and alias, unquoted. A reserved word of any dialect is never taken for an alias. A derived table is skipped, but its own `FROM` is read like the rest. The editor completes `o.` with the columns of the table `o` stands for; a driver finds the table behind the alias an engine's plan shows.
- **`tokenize`.** Returns tokens that cover the input exactly, with no gaps or overlaps, by the dialect rules above. Numbers include `0x1F`, `0b101` and `0o17`.
- **`findParameters`.** The query parameters of a text in the styles given (`query.parameterStyles`): `:name` (also `@name` and `$name` where the dialect reads them), `$1`, `?` and `?3`, and `${name}`, in text order. It reads them off `tokenize` in one O(n) pass, so strings (dollar-quoted bodies too), comments and quoted names never hold one, and `::` casts never read as `:type`. `:name` right after an operand or inside `[…]` (a label, an array slice) isn't one, and on a dialect with `questionMarkOperator` (Postgres) a `?` between two operands, or written `?|` / `?&`, is the jsonb operator. Keys follow `QUERY_PARAM_KEY_PATTERN`: a bare `?` is keyed by its position among the bare `?` found. The corpus is `test/params-cases.ts`.
- **`substituteParameters`.** One statement with each of its parameters replaced (the driver's placeholder, or a literal), and `originalOffset` mapping an offset in the result back to the statement, so an error position lands on the user's text.
- **The charts module (WP 5.15).** Not about SQL, but pure and browser-safe, and the core, the mock and the app all need it, so it lives here. `roleOf` maps a column's kind to a time, number or category role (or none: JSON, binary, arrays, other). `axisOf` puts bar and pie on a category axis whatever x is, and line, area and scatter on a number or time axis, a category axis, or the row number without x. `chartProblem` names why a result can't draw a chart (`noSeries`, `unknownColumn`, `notChartable`, `mixedAggregates`, `pieShape`, `notNumeric`); a repeated column name means its first column. `toNumber` reads finite doubles from numbers, bigints and decimals; `toTime` places a date or timestamp by its wall-clock text read as UTC, ignoring any offset, and refuses `infinity`, BC and impossible dates; `toCategory` is the cell's text, cut to `CHART_LABEL_MAX_LENGTH` with "…". `toTime` reads the digits by hand, as a chart reads one per row of a million-row result. `addRow` adds a row's series cells to a group's tallies (`count`: non-null cells; `sum` and `avg`: numbers) and says whether it had any value; `tallyValue` reads a tally (null with nothing to add up), so the core and the mock aggregate alike.
