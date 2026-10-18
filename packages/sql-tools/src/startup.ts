import { STARTUP_SQL_MAX_LENGTH, type StatementKind } from '@suite/contracts';

import { classify } from './classify';
import { splitStatements } from './split';
import { significant, tokenize, tokenizeWith } from './tokenize';
import type { SqlDialect, Token } from './types';

// The startup SQL rule (spec 10.5 §7.3), shared by the connection form, `connections.save` validation and the gate:
// startup statements may read or change session settings, nothing else.

export const STARTUP_SQL_MAX_STATEMENTS = 20;

export type StartupProblemReason =
  | 'tooLong'
  | 'tooManyStatements'
  | 'notAllowed'
  | 'disablesReadOnly'
  | 'changesServer'
  | 'switchesDatabase'
  | 'executableComment'
  | 'backslash';

export interface StartupProblem {
  /** 1-based; null for a problem with the whole text. */
  statement: number | null;
  reason: StartupProblemReason;
  /** The statement's classified kind; null for a whole-text problem. */
  kind: StatementKind | null;
}

/**
 * Engines whose server settings decide whether `\` escapes a quote (MySQL's and MariaDB's `NO_BACKSLASH_ESCAPES`,
 * Postgres's `standard_conforming_strings`), which a statement before can change. The lexer has one reading, so where a
 * string, and so a statement, ends can differ from the server's: `SET @x = '\', GLOBAL max_connections = 1 -- '` reads
 * as one session SET. A backslash anywhere in their startup SQL is refused outright. SQLite's never escapes.
 */
const BACKSLASH_ESCAPES: ReadonlySet<SqlDialect> = new Set(['mysql', 'mariadb', 'postgres']);

/** MySQL and MariaDB words that make a SET change the server instead of the session. */
const SERVER_SCOPES = new Set(['GLOBAL', 'PERSIST', 'PERSIST_ONLY']);

const isMySql = (dialect: SqlDialect): boolean => dialect === 'mysql' || dialect === 'mariadb';

/** The opening of a MySQL executable comment (`/*!50003`) or MariaDB's (`/*M!100100`), in any case. */
const EXECUTABLE_COMMENT = /^\/\*M?!/i;

/**
 * A statement's tokens as a server can read them: on MySQL and MariaDB both readings of an executable comment, its
 * content as code (a server at or past its version) and as a comment (an older one), as `classify` reads them.
 */
const readings = (sql: string, dialect: SqlDialect): Token[][] =>
  isMySql(dialect)
    ? [tokenizeWith(sql, dialect, true), tokenizeWith(sql, dialect, false)]
    : [tokenize(sql, dialect)];

/**
 * Whether a MySQL or MariaDB statement holds an executable comment. The server runs its content or skips it by its
 * version, so the rule can't tell what runs: such a statement is refused outright. `/*M!` counts on MySQL too (a MySQL
 * connection can reach a MariaDB server). Its opening is an `other` token in one reading and a comment in the other.
 */
function hasExecutableComment(sql: string, dialect: SqlDialect): boolean {
  return (
    isMySql(dialect) &&
    readings(sql, dialect).some((tokens) => tokens.some((token) => EXECUTABLE_COMMENT.test(token.text)))
  );
}

/** The words of a reading: no comments, no MySQL executable-comment markers, uppercased. Strings and quoted names
 *  keep their type, except MySQL backtick and double-quoted names: SET accepts them for variable names and scopes, so
 *  they count as words (quotes stripped, a doubled quote unescaped). Double quotes delimit names once a statement
 *  before turns ANSI_QUOTES on, so a double-quoted string counts as a word too, which can only refuse more. */
function words(tokens: Token[], dialect: SqlDialect): { text: string; word: boolean }[] {
  return significant(tokens)
    .filter(
      (token) => !(token.type === 'other' && (EXECUTABLE_COMMENT.test(token.text) || token.text === '*/')),
    )
    .map((token) => {
      const quote = token.text[0];
      const quoted = token.type === 'string' || token.type === 'quotedIdentifier';
      if (isMySql(dialect) && quoted && (quote === '`' || quote === '"')) {
        const name = token.text.slice(1, -1).replaceAll(`${quote}${quote}`, quote);
        return { text: name.toUpperCase(), word: true };
      }
      return { text: token.text.toUpperCase(), word: !quoted };
    });
}

/** The engine refusal of one reading's words; see `engineRefusal`. */
function wordRefusal(list: { text: string }[], dialect: SqlDialect): StartupProblemReason | null {
  const first = list[0]?.text;
  if (isMySql(dialect)) {
    if (first === 'USE') return 'switchesDatabase';
    if (first === 'SET') {
      // `SET STATEMENT var = value FOR <statement>` runs a statement of any kind.
      if (list[1]?.text === 'STATEMENT') return 'notAllowed';
      const server = list.some(
        (token) => SERVER_SCOPES.has(token.text) || /^@@(GLOBAL|PERSIST|PERSIST_ONLY)\b/.test(token.text),
      );
      // `@@global.x` lexes as one identifier token, so the marker is a prefix test.
      if (server) return 'changesServer';
      // Every assignment is refused, 0 or 1. `@@session.autocommit` is one token; `@autocommit` (a user variable) is not.
      if (
        list.some(
          (token) => token.text === 'AUTOCOMMIT' || /^@@((SESSION|LOCAL)\.)?AUTOCOMMIT$/.test(token.text),
        )
      )
        return 'notAllowed';
    }
  }
  if (dialect === 'sqlite') {
    if (first === 'ATTACH') return 'notAllowed';
    // `load_extension(...)` loads native code; the classifier sees only a SELECT.
    if (list.some((token, at) => token.text === 'LOAD_EXTENSION' && list[at + 1]?.text === '('))
      return 'notAllowed';
  }
  return null;
}

/**
 * Refusals on top of the classifier: it calls `USE`, `SET GLOBAL`, `SET autocommit` (which leaves every session
 * inside a transaction) and MariaDB's `SET STATEMENT … FOR <any statement>` session statements; SQLite's `ATTACH` and
 * `load_extension` are `unknown` today, checked again here so a classifier change can't let them through. On MySQL and
 * MariaDB both readings of an executable comment are checked, the riskier winning, so relaxing the outright refusal of
 * executable comments can't let through what one reading hides. Exported for its tests only.
 */
export function engineRefusal(sql: string, dialect: SqlDialect): StartupProblemReason | null {
  for (const tokens of readings(sql, dialect)) {
    const reason = wordRefusal(
      words(tokens, dialect).filter((token) => token.word),
      dialect,
    );
    if (reason) return reason;
  }
  return null;
}

export function startupProblems(sql: string, dialect: SqlDialect): StartupProblem[] {
  const problems: StartupProblem[] = [];
  const statements = splitStatements(sql, dialect).filter(
    (range) => significant(tokenize(range.text, dialect)).length > 0,
  );
  if (sql.length > STARTUP_SQL_MAX_LENGTH) problems.push({ statement: null, reason: 'tooLong', kind: null });
  if (statements.length > STARTUP_SQL_MAX_STATEMENTS)
    problems.push({ statement: null, reason: 'tooManyStatements', kind: null });
  // A whole-text problem: the statements themselves are read past a backslash the server may read otherwise.
  if (BACKSLASH_ESCAPES.has(dialect) && sql.includes('\\'))
    problems.push({ statement: null, reason: 'backslash', kind: null });
  statements.forEach((range, at) => {
    const { kind, reasons } = classify(range.text, dialect);
    // An executable comment first (nothing else about the statement is certain), then read-only can't be turned off;
    // an engine refusal outranks the generic one. Read or session kinds that aren't destructive pass (a destructive
    // one carries `disablesReadOnly`, the only reason a session can have).
    const reason: StartupProblemReason | null = hasExecutableComment(range.text, dialect)
      ? 'executableComment'
      : reasons.includes('disablesReadOnly')
        ? 'disablesReadOnly'
        : (engineRefusal(range.text, dialect) ??
          (kind !== 'read' && kind !== 'session' ? 'notAllowed' : null));
    if (reason) problems.push({ statement: at + 1, reason, kind });
  });
  return problems;
}
