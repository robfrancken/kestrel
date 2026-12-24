import type { SafetyReason } from '@suite/contracts';
import type { DialectOptions, ParamTypes } from 'sql-formatter';

import type { SqlDialect } from '../types';
import { rules as clickhouse } from './clickhouse';
import { rules as cockroachdb } from './cockroachdb';
import { rules as duckdb } from './duckdb';
import { rules as generic } from './generic';
import { rules as mariadb } from './mariadb';
import { rules as mysql } from './mysql';
import { rules as postgres } from './postgres';
import { rules as redshift } from './redshift';
import { rules as sqlite } from './sqlite';
import { rules as sqlserver } from './sqlserver';

/** A system procedure `classify` knows (T-SQL's `sp_help`): what it does, and how many arguments, by position, keep it so. */
export interface Procedure {
  readonly kind: 'read' | 'ddl';
  readonly maxArguments?: number;
}

/**
 * The grammar that finds statements without semicolons (T-SQL, WP 5.3 §2.12): the words that start a statement, the
 * reserved words, the reserved words each statement takes (`clauses`; a start word not listed takes any), and the
 * system procedures by upper-case name.
 */
export interface ImplicitStatements {
  readonly starts: ReadonlySet<string>;
  readonly reserved: ReadonlySet<string>;
  readonly clauses: ReadonlyMap<string, ReadonlySet<string>>;
  readonly procedures: ReadonlyMap<string, Procedure>;
}

// Every way the dialects differ, as data. The lexer, splitter, classifier, quoting, startup rule and formatter read
// these flags and never test the dialect itself (test/dialect-rules.test.ts), so a dialect is one file here: it
// overrides `generic` (or the dialect it is built on) and is listed in RULES.

export interface DialectRules {
  readonly dialect: SqlDialect;

  // Tokens.
  /** The quote `quoteIdentifier` uses; `[` closes with `]`. */
  readonly identifierQuote: '"' | '`' | '[';
  /** `` `name` `` is a quoted identifier. */
  readonly backtickIdentifiers: boolean;
  /** `[name]` is a quoted identifier; otherwise `[` is punctuation. */
  readonly bracketIdentifiers: boolean;
  /** `"…"` is a string, not a quoted identifier. */
  readonly doubleQuotedStrings: boolean;
  /** A backslash escapes the next character in `'…'` (and in `"…"` strings). */
  readonly backslashEscapes: boolean;
  /** `E'…'` strings, which take backslash escapes. */
  readonly escapeStrings: boolean;
  /** CockroachDB's `b'…'` bytes (lower case only), which take backslash escapes; `B'…'` stays a bit string. */
  readonly bytesLiterals: boolean;
  /**
   * `B'…'` and `X'…'` (either case) are bit and hex strings, which never take backslash escapes, even where plain
   * strings do (Redshift, whose lexer is PostgreSQL 8.0's).
   */
  readonly bitStrings: boolean;
  /**
   * The dialect whose lexer reads this dialect's batches a second way, where the server's reading of strings isn't
   * certain (Redshift's backslashes, Q8): where the two readings disagree on where a statement ends or what it is,
   * `classify` gives `unknown` with `ambiguousSql`. Null for one reading.
   */
  readonly alsoLexedAs: SqlDialect | null;
  /** `$$…$$` and `$tag$…$tag$` strings, and `$1` positional parameters. */
  readonly dollarQuotes: boolean;
  /**
   * ClickHouse's heredocs: `$$…$$` and `$tag$…$tag$` strings, the tag ASCII word characters (so `$1$x$1$` is one), and
   * no `$1` parameters. An opener the rest of the text never closes isn't one: `$$` is then a `$` token and `$t$x` a
   * name (`dollarNames`), which the lexer can only tell at the end of the input.
   */
  readonly heredocs: boolean;
  /**
   * `$` may start or continue a bare name (`$x`, `a$b`, `$1`), never a parameter or a money literal. A name that starts
   * with digits (`1a`) takes no `$`, as ClickHouse reads it: `1a$$…$$` is `1a` and a heredoc.
   */
  readonly dollarNames: boolean;
  /**
   * A backslash escapes the next character in `"…"` and `` `…` `` names, which also close on a doubled quote;
   * `quoteIdentifier` then doubles backslashes too.
   */
  readonly identifierEscapes: boolean;
  /** `‘…’` is a string and `“…”` a quoted name, each closed by its first right-hand quote, without escapes. */
  readonly unicodeQuotes: boolean;
  /**
   * Names are ASCII (`[A-Za-z0-9_$]`), and every other non-ASCII character outside strings, quoted names and comments
   * that isn't one of `extraSpaces` is an `other` token on its own. ClickHouse reads such a character as an error (or
   * U+2212 as a minus), and a reading that differs could hide a call, so `classify` gives a statement with an `other`
   * token (but `:`, `$` and `@`, which are tokens there) `unknown`.
   */
  readonly asciiWords: boolean;
  /** `#` starts a line comment. */
  readonly hashComments: boolean;
  /**
   * `#` starts a comment only when a space or `!` follows it (`# note`, `#!shebang`); otherwise it is an `other` token
   * on its own, a lexer error the classifier fails closed on (ClickHouse's `#x`).
   */
  readonly hashCommentNeedsSpace: boolean;
  /** `//` starts a line comment. */
  readonly slashComments: boolean;
  /** `--` starts a comment only when whitespace or a control character follows it. */
  readonly dashCommentNeedsSpace: boolean;
  /** Block comments nest: `/* /* *\/ *\/`. */
  readonly nestedComments: boolean;
  /** `/*!50003 … *\/` holds code that a server at or past the version runs. */
  readonly executableComments: boolean;
  /** MariaDB's `/*M!100100 … *\/` too. */
  readonly mariadbExecutableComments: boolean;
  /** `@var` and `@@var` are identifiers. */
  readonly userVariables: boolean;
  /** `#name` and `##name` are identifiers (T-SQL's temporary tables), not comments. */
  readonly hashIdentifiers: boolean;
  /** `N'…'` is one string. */
  readonly nationalStrings: boolean;
  /**
   * `$` starts a money literal (`$1.50`, or a bare `$`), never a parameter; `$action` and the other pseudo-columns are
   * words.
   */
  readonly moneyLiterals: boolean;
  /**
   * A number ends where its digits end: `0x` is an empty binary and `1e` a float, so a word right after one is a token
   * of its own (`0xUPDATE` is `0x UPDATE`), which `classify` fails closed on (T-SQL; review of WP 5.3 PR 2).
   */
  readonly numbersEndAtDigits: boolean;
  /** The characters that start a named parameter (`:name`, `@name`, `$name`). `?` and `?1` are parameters in every dialect. */
  readonly namedParameterPrefixes: string;
  /** `?`, `?|` and `?&` are also operators (Postgres jsonb): findParameters reads a `?` between operands as one. */
  readonly questionMarkOperator: boolean;
  /**
   * The `?` operator is a ternary (`cond ? a : b`): in `findParameters`, the next `:` at its parenthesis depth closes
   * it and is never a `:name` prefix, so `a ? b :c` has no parameter.
   */
  readonly ternaryColon: boolean;
  /**
   * The server's own substitutions, `{name:Type}`, lexed token by token like any SQL (so a `'}'` in the type is a
   * string). `findParameters` skips the type, up to the `}` that closes the `{` (parentheses counted), so its `:` is
   * never a `:name` prefix.
   */
  readonly substitutions: boolean;
  /** Every non-ASCII character is an identifier character, non-ASCII spaces included (the server's own rule). */
  readonly unicodeIdentifiers: boolean;
  /**
   * Non-ASCII characters that are spaces outside strings, quoted names and comments, even with `unicodeIdentifiers`:
   * DuckDB's parser replaces these with ASCII spaces before it reads the SQL. When set, they are the only non-ASCII
   * spaces (ClickHouse's own list, which differs from JavaScript's `\s`).
   */
  readonly extraSpaces: string;
  /** A name `quoteName` may leave bare: one the dialect reads back as the same name. */
  readonly bareName: RegExp;
  /** Key words a bare name can't be, lower case: `quoteName` quotes them. */
  readonly reservedWords: ReadonlySet<string>;

  // Statements.
  /** A delimiter inside parentheses doesn't end the statement (psql's rule, for multi-action rules). */
  readonly parenthesesHoldDelimiter: boolean;
  /** `BEGIN ATOMIC … END` bodies, with `CASE … END` inside, hold delimiters. */
  readonly atomicBodies: boolean;
  /** `CREATE [TEMP] TRIGGER … BEGIN … END` bodies, with `CASE … END` inside, hold delimiters. */
  readonly triggerBodies: boolean;
  /** `COPY`: data lines after `COPY … FROM STDIN` belong to no statement, and `COPY … TO STDOUT` reads. */
  readonly copy: boolean;
  /** psql meta-command lines (`\connect db`) are statements of their own. */
  readonly metaCommands: boolean;
  /** The client-side `DELIMITER` directive. */
  readonly delimiterDirective: boolean;
  /**
   * A line whose only content is `GO` (any case, then an optional `--` comment) ends the piece and belongs to none;
   * `GO <count>` ends it too and is a piece of its own. SQL Server's tools send each piece as one batch.
   */
  readonly batchSeparator: boolean;
  /** `;` ends a piece. False where pieces are batches: `;` then ends a statement inside one, never the batch. */
  readonly semicolonEnds: boolean;
  /** `\G` outside quotes ends a statement, as `;` does (ClickHouse's vertical-output delimiter). */
  readonly splitOnVerticalDelimiter: boolean;
  /**
   * A top-level `PARALLEL WITH` joins statements the server runs together, as one query (ClickHouse): the splitter keeps
   * the piece whole, and `classify`, `statementsIn` and `countStatements` take each statement on its own.
   */
  readonly parallelWith: boolean;
  /**
   * The largest piece a stream holds, in UTF-16 bytes (the driver's count); a stream fails as soon as the piece it
   * holds passes it, before reading on. Null for no cap.
   */
  readonly maxPieceBytes: number | null;

  // Classification.
  /**
   * What `SELECT … INTO` does: create a table, write a file or set variables (MySQL's targets), or nobody knows.
   * `none`: the dialect refuses SELECT … INTO, so an INTO belongs to the query (DuckDB's `UNPIVOT … INTO NAME k`).
   */
  readonly selectInto: 'createsTable' | 'mysqlTargets' | 'unknown' | 'none';
  /** First words, beyond SELECT, VALUES, TABLE and WITH, that start a query (DuckDB's `FROM t`, `SUMMARIZE t`). */
  readonly extraQueryStarts: ReadonlySet<string>;
  /** `CREATE OR REPLACE TABLE` replaces the table's rows, so it counts as a drop. */
  readonly replaceTableDrops: boolean;
  /**
   * `REPLACE …`, `INSERT OR REPLACE …` and `UPDATE OR REPLACE …` delete the row a new one conflicts with, and what
   * cascades from it, before writing (SQLite, MySQL): `dataLoss`.
   */
  readonly replaceDeletes: boolean;
  /** First words, beyond INSERT, MERGE and REPLACE, of statements that write rows (CockroachDB's UPSERT). */
  readonly extraWrites: ReadonlySet<string>;
  /**
   * First words, beyond CREATE, ALTER, DROP, TRUNCATE, RENAME, GRANT and REVOKE, of statements that change the schema,
   * with the reasons each always has (ClickHouse's `DETACH`, which hides the object until it is attached again: `drop`).
   */
  readonly extraDdl: ReadonlyMap<string, readonly SafetyReason[]>;
  /**
   * First words of statements that are `unknown` whatever follows: they reach the server's disks, other sessions or the
   * whole server (ClickHouse's SYSTEM, KILL, OPTIMIZE, BACKUP, RESTORE and WATCH).
   */
  readonly unknownStarts: ReadonlySet<string>;
  /**
   * By a statement's first word, words at its top level that make it reach the server's files, disks or Keeper:
   * `unknown` (ClickHouse's `ALTER … FREEZE`, `… TO DISK`, `ATTACH TABLE … FROM '<path>'`).
   */
  readonly outsideWords: ReadonlyMap<string, ReadonlySet<string>>;
  /** Word sequences that make any statement `unknown` wherever they appear (ClickHouse's `INTO OUTFILE`). */
  readonly outsidePhrases: readonly (readonly string[])[];
  /**
   * `ALTER TABLE` takes ClickHouse's actions: a top-level `UPDATE … WHERE` or `DELETE WHERE` action writes rows, with
   * the reasons its own WHERE gives (`WHERE 1` → `missingWhere`, and `deleteAll` for DELETE). With other actions the
   * ALTER is ddl too. Actions may be in parentheses (`ALTER TABLE t (DELETE WHERE 1)`), which are read as if absent.
   */
  readonly alterMutations: boolean;
  /** The leading words of ALTER actions, beyond DROP and TRUNCATE, that can remove rows: `alterDrop`. */
  readonly alterDrops: readonly (readonly string[])[];
  /** Top-level words, beyond RETURNING, ORDER and LIMIT, that end an UPDATE's or DELETE's WHERE (`SETTINGS`). */
  readonly whereEnds: ReadonlySet<string>;
  /** WITH only ever leads a query (ClickHouse's, which also names expressions: `WITH 1 AS x SELECT x`). */
  readonly withIsQuery: boolean;
  /**
   * CockroachDB's statement sources: a `[` that doesn't follow a value (`FROM [DELETE … RETURNING id]`) holds a
   * statement, which is classified with the one around it; `[FUNCTION n]` calls a function by its id.
   */
  readonly statementSources: boolean;
  /**
   * Statements need no `;`: a statement also starts at one of the grammar's start words, unless a continuation rule
   * keeps the word in the statement before (T-SQL). Null where `;` alone ends a statement.
   */
  readonly implicitStatements: ImplicitStatements | null;
  /** Built-in functions with side effects, upper-cased: a statement that calls one, anywhere, is `unknown`. */
  readonly sideEffectFunctions: ReadonlySet<string>;
  /**
   * Upper-cased prefixes of function families with side effects (ClickHouse's `ICEBERG`, `S3`, `URL` …), matched as
   * `sideEffectFunctions` are, so a member a release adds is caught too. `sideEffectCalls` gives both to the core.
   */
  readonly sideEffectPrefixes: readonly string[];
  /**
   * Schemas whose functions have side effects, upper-cased (`crdb_internal`): a call `schema.f(…)` is `unknown`, and
   * so is a SET or set_config that names one, which could put it on the search path.
   */
  readonly sideEffectSchemas: ReadonlySet<string>;
  /**
   * `U&"…"` names, whose `\0070` escapes (or `UESCAPE`'s character) can spell any function the classifier looks for: a
   * statement with one, or with `UESCAPE`, is `unknown`. A `U&'…'` string is a value, and stays one.
   */
  readonly unicodeEscapes: boolean;
  /**
   * CockroachDB lower-cases `İ` (U+0130), `ı` (U+0131) and the Kelvin sign (U+212A) to ASCII before it looks up key
   * words, where Postgres keeps them: a statement with an unquoted word holding one is `unknown`, and is also classified
   * as CockroachDB reads it (security review of #438).
   */
  readonly foldsToAscii: boolean;
  /** `SET CLUSTER SETTING` and `RESET CLUSTER SETTING` change the whole cluster: `ddl`, never `session`. */
  readonly clusterSettings: boolean;
  /** Words after SHOW that read outside the database (CockroachDB's `SHOW BACKUP[S]`, from external storage): `unknown`. */
  readonly externalShows: ReadonlySet<string>;
  /**
   * By a statement's first word, the options that make it delete data outside the database (Redshift's UNLOAD …
   * CLEANPATH or ALLOWOVERWRITE, which delete S3 objects): with one at its top level it gets `dataLoss`.
   */
  readonly dataLossOptions: ReadonlyMap<string, ReadonlySet<string>>;
  /** `set_config(name, value, …)` sets a session setting. */
  readonly setConfig: boolean;
  /** MySQL's EXPLAIN family: `EXPLAIN t` describes a table, `DESCRIBE <statement>` explains it and `ANALYZE <statement>`
   *  runs it. */
  readonly mysqlExplain: boolean;
  /** `EXPLAIN ANALYZE` runs the statement. */
  readonly explainAnalyzeRuns: boolean;
  /**
   * EXPLAIN is `EXPLAIN [ANALYZE] [(options)] <statement>`: the statement follows directly, and an ANALYZE option runs
   * it whatever value it is given (DuckDB: `EXPLAIN (ANALYZE false) DELETE …` deletes).
   */
  readonly strictExplain: boolean;
  /** `PRAGMA`. */
  readonly pragmas: boolean;
  /** `ATTACH`, `DETACH` and `VACUUM INTO`: statements that open or write a database file they name. */
  readonly attach: boolean;
  /**
   * The leading words of the statements that read or write a file they name, or install or load an extension: the
   * safety gate refuses them (`opensFiles`). An EXPLAIN of one counts too, since EXPLAIN ANALYZE runs it.
   */
  readonly fileStatements: readonly (readonly string[])[];
  /** `SET PASSWORD` changes an account. */
  readonly setPassword: boolean;
  /** `SET DEFAULT ROLE` changes a user's default roles: ddl, not session. */
  readonly setDefaultRole: boolean;
  /**
   * Settings, upper-cased, that keep read-only on only at 1 or 2 (ClickHouse's `readonly`). Set to anything else in a
   * SET, or in a SETTINGS clause at any depth, they add `disablesReadOnly`.
   */
  readonly readOnlySettings: ReadonlySet<string>;

  // Startup SQL (spec 10.5 §7.3).
  /**
   * Server settings decide whether `\` escapes a quote (MySQL's and MariaDB's `NO_BACKSLASH_ESCAPES`, Postgres's
   * `standard_conforming_strings`), which a statement before can change. The lexer has one reading, so where a string,
   * and so a statement, ends can differ from the server's: `SET @x = '\', GLOBAL max_connections = 1 -- '` reads as one
   * session SET. A backslash anywhere in startup SQL is refused outright. SQLite's never escapes.
   */
  readonly settingsDecideBackslash: boolean;
  /** A statement that starts with `USE` is refused: the connection picks the database. */
  readonly startupRefusesUse: boolean;
  /** MySQL's SET rules: server scopes, `SET STATEMENT`, `autocommit` and the client character set are refused, and SET
   *  reads quoted names as words. */
  readonly mysqlSet: boolean;
  /** Functions startup SQL may not call, upper-cased. */
  readonly refusedStartupFunctions: ReadonlySet<string>;

  // Formatting.
  /** The `sql-formatter` language. */
  readonly formatter: DialectOptions;
  /** Parameters `sql-formatter` should accept, matching what the lexer reads as parameters; null for its defaults. */
  readonly formatterParams: ParamTypes | null;
}

export const RULES: Readonly<Record<SqlDialect, DialectRules>> = {
  generic,
  postgres,
  mysql,
  mariadb,
  sqlite,
  duckdb,
  sqlserver,
  cockroachdb,
  redshift,
  clickhouse,
};

export const rulesFor = (dialect: SqlDialect): DialectRules => RULES[dialect];

/**
 * A dialect's functions with side effects as the core's function lists write them (WP 5.5, review of #497): lower
 * case, a family prefix ending in `*`. The core's MCP and `ai` checks take ClickHouse's from here, so the gate and the
 * bridge read one list.
 */
export function sideEffectCalls(dialect: SqlDialect): string[] {
  const { sideEffectFunctions, sideEffectPrefixes } = RULES[dialect];
  return [
    ...sideEffectPrefixes.map((prefix) => `${prefix.toLowerCase()}*`),
    ...[...sideEffectFunctions].map((name) => name.toLowerCase()),
  ];
}

// The SQL dialect an engine writes (WP 5.7), where no driver is at hand to say: the app's features, the core's
// fallback and the mock all take it from here. A dialect's own id names its engine; libSQL writes SQLite's SQL.

/** Each dialect's own engine: adding a dialect without its engine here fails to type-check. */
const OWN_ENGINES: Record<Exclude<SqlDialect, 'generic'>, SqlDialect> = {
  postgres: 'postgres',
  mysql: 'mysql',
  mariadb: 'mariadb',
  sqlite: 'sqlite',
  duckdb: 'duckdb',
  sqlserver: 'sqlserver',
  cockroachdb: 'cockroachdb',
  redshift: 'redshift',
  clickhouse: 'clickhouse',
};

/** Engines that write another engine's SQL. */
const ENGINE_ALIASES: Readonly<Record<string, SqlDialect>> = { libsql: 'sqlite' };

const BY_ENGINE: ReadonlyMap<string, SqlDialect> = new Map(
  Object.entries({ ...OWN_ENGINES, ...ENGINE_ALIASES }),
);

/** The dialect `engine` writes; `generic` for any other engine, and for none. */
export function dialectOfEngine(engine: string | null | undefined): SqlDialect {
  return (engine == null ? undefined : BY_ENGINE.get(engine)) ?? 'generic';
}
