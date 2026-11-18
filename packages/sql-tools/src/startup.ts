import { STARTUP_SQL_MAX_LENGTH, type StatementKind } from '@suite/contracts';

import { classify, countStatements, opensFiles, statementsIn } from './classify';
import { rulesFor, type DialectRules } from './dialects';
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
  | 'backslash'
  | 'unsafeCharset';

export interface StartupProblem {
  /** 1-based; null for a problem with the whole text. */
  statement: number | null;
  reason: StartupProblemReason;
  /** The statement's classified kind; null for a whole-text problem. */
  kind: StatementKind | null;
}

/** MySQL and MariaDB words that make a SET change the server instead of the session. */
const SERVER_SCOPES = new Set(['GLOBAL', 'PERSIST', 'PERSIST_ONLY']);

/**
 * The MySQL and MariaDB character sets with a multi-byte character whose last byte is 0x5C (`\`), the ones the
 * servers' own escaping flags as dangerous. With one as the client character set, the server reads the backslash
 * that escapes a quote as part of the character before it (`中\'`), and the quote ends the string.
 */
const ESCAPE_BREAKING_CHARSETS = ['BIG5', 'CP932', 'GB18030', 'GBK', 'SJIS'];

/** Whether a MySQL or MariaDB character set or collation name (`gbk`, `GBK_CHINESE_CI`) is one of those, any case. */
export function breaksEscaping(name: string): boolean {
  const upper = name.toUpperCase();
  return ESCAPE_BREAKING_CHARSETS.some((charset) => upper === charset || upper.startsWith(`${charset}_`));
}

/** The session variables whose value is the client side's character set, or a collation, which names its set. */
const CHARSET_VARIABLE =
  /^(@@((SESSION|LOCAL)\.)?)?(CHARACTER_SET_(CLIENT|CONNECTION|RESULTS)|COLLATION_CONNECTION)$/;

/** The opening of a MySQL executable comment (`/*!50003`) or MariaDB's (`/*M!100100`), in any case. */
const EXECUTABLE_COMMENT = /^\/\*M?!/i;

/**
 * A statement's tokens as a server can read them: on MySQL and MariaDB both readings of an executable comment, its
 * content as code (a server at or past its version) and as a comment (an older one), as `classify` reads them.
 */
const readings = (sql: string, rules: DialectRules): Token[][] =>
  rules.executableComments
    ? [tokenizeWith(sql, rules.dialect, true), tokenizeWith(sql, rules.dialect, false)]
    : [tokenize(sql, rules.dialect)];

/**
 * Whether a MySQL or MariaDB statement holds an executable comment. The server runs its content or skips it by its
 * version, so the rule can't tell what runs: such a statement is refused outright. `/*M!` counts on MySQL too (a MySQL
 * connection can reach a MariaDB server). Its opening is an `other` token in one reading and a comment in the other.
 */
function hasExecutableComment(sql: string, rules: DialectRules): boolean {
  return (
    rules.executableComments &&
    readings(sql, rules).some((tokens) => tokens.some((token) => EXECUTABLE_COMMENT.test(token.text)))
  );
}

/** One token of a reading, uppercased: `word` unless it's a string or a quoted name; see `words`. */
interface Word {
  text: string;
  word: boolean;
}

/** The words of a reading: no comments, no MySQL executable-comment markers, uppercased. Strings and quoted names
 *  keep their type, except MySQL backtick and double-quoted names: SET accepts them for variable names and scopes, so
 *  they count as words (quotes stripped, a doubled quote unescaped). Double quotes delimit names once a statement
 *  before turns ANSI_QUOTES on, so a double-quoted string counts as a word too, which can only refuse more. */
function words(tokens: Token[], rules: DialectRules): Word[] {
  return significant(tokens)
    .filter(
      (token) => !(token.type === 'other' && (EXECUTABLE_COMMENT.test(token.text) || token.text === '*/')),
    )
    .map((token) => {
      const quote = token.text[0];
      const quoted = token.type === 'string' || token.type === 'quotedIdentifier';
      if (rules.mysqlSet && quoted && (quote === '`' || quote === '"')) {
        const name = token.text.slice(1, -1).replaceAll(`${quote}${quote}`, quote);
        return { text: name.toUpperCase(), word: true };
      }
      return { text: token.text.toUpperCase(), word: !quoted };
    });
}

/**
 * Whether a SET names a `readOnlySettings` setting, quoted or not, whatever its value: ClickHouse's driver keeps
 * `readonly` itself (WP 5.5 §2.5), so startup SQL sets it to no level.
 */
const setsReadOnly = (list: Word[], rules: DialectRules): boolean =>
  list[0]?.text === 'SET' &&
  list.some((token) => rules.readOnlySettings.has(token.word ? token.text : token.text.slice(1, -1)));

/** The engine refusal of one reading's words; see `engineRefusal`. */
function wordRefusal(list: { text: string }[], rules: DialectRules): StartupProblemReason | null {
  const first = list[0]?.text;
  if (rules.startupRefusesUse && first === 'USE') return 'switchesDatabase';
  if (rules.mysqlSet) {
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
  // `load_extension(...)` loads native code; the classifier sees only a SELECT.
  if (list.some((token, at) => rules.refusedStartupFunctions.has(token.text) && list[at + 1]?.text === '('))
    return 'notAllowed';
  return null;
}

/**
 * The values a MySQL or MariaDB SET assignment gives the client side's character set, each as its words: the set and
 * collation of `NAMES x [COLLATE y]`, the set of `CHARACTER SET x` and `CHARSET x`, or what follows the `=` of a
 * variable that holds one, however it's written (`character_set_client`, `@@session.character_set_results`,
 * `@@ local . collation_connection`). None for any other assignment.
 */
function charsetValues(assignment: Word[]): Word[][] {
  let rest = assignment;
  while (rest[0]?.text === 'SESSION' || rest[0]?.text === 'LOCAL') rest = rest.slice(1);
  const [first, second] = rest;
  if (first?.text === 'NAMES') {
    const collate = rest.findIndex((token) => token.text === 'COLLATE');
    return collate < 0 ? [rest.slice(1)] : [rest.slice(1, collate), rest.slice(collate + 1)];
  }
  if (first?.text === 'CHARSET') return [rest.slice(1)];
  if (first?.text === 'CHARACTER' && second?.text === 'SET') return [rest.slice(2)];
  // `:=` lexes as `:` and `=`.
  const equals = rest.findIndex((token) => token.text === '=');
  return equals > 0 && rest.slice(0, equals).some((token) => CHARSET_VARIABLE.test(token.text))
    ? [rest.slice(equals + 1)]
    : [];
}

/**
 * A value's character set or collation name, uppercased: one word or one quoted name. Null for anything else, which
 * the rule can't read as a name and so could be any character set: `DEFAULT` (the server's own setting), a variable,
 * a number (a collation id), a hex or introduced string (`X'67626b'`, `_latin1'gbk'`), an expression.
 */
function charsetName(value: Word[]): string | null {
  const [token] = value;
  if (value.length !== 1 || !token) return null;
  const name = token.word ? token.text : /^'([^']*)'$/.exec(token.text)?.[1];
  return name !== undefined && name !== 'DEFAULT' && /^[A-Z][A-Z0-9_]*$/.test(name) ? name : null;
}

/**
 * The refusal of a MySQL or MariaDB SET that gives the client side a character set that breaks the escaping of
 * quotes, or one the rule can't read as a name, in any of its assignments. They're split at every comma: one inside a
 * value's parentheses can only refuse more.
 */
function charsetRefusal(list: Word[]): StartupProblemReason | null {
  if (list[0]?.text !== 'SET') return null;
  const assignments: Word[][] = [[]];
  for (const token of list.slice(1)) {
    if (token.text === ',') assignments.push([]);
    else assignments.at(-1)?.push(token);
  }
  const unsafe = assignments.flatMap(charsetValues).some((value) => {
    const name = charsetName(value);
    return name === null || breaksEscaping(name);
  });
  return unsafe ? 'unsafeCharset' : null;
}

/**
 * Refusals on top of the classifier: it calls `USE`, `SET GLOBAL`, `SET autocommit` (which leaves every session
 * inside a transaction), MariaDB's `SET STATEMENT … FOR <any statement>`, ClickHouse's `SET readonly = 2` and a
 * character set that breaks the escaping of quotes (`SET NAMES gbk`) session statements; SQLite's `ATTACH`, `VACUUM INTO` (`opensFiles`) and `load_extension`
 * aren't reads today, checked again here so a classifier change can't let them through. On MySQL and MariaDB both
 * readings of an executable comment are checked, the riskier winning, so relaxing the outright refusal of executable
 * comments can't let through what one reading hides. Exported for its tests only.
 */
export function engineRefusal(sql: string, dialect: SqlDialect): StartupProblemReason | null {
  if (opensFiles(sql, dialect)) return 'notAllowed';
  const rules = rulesFor(dialect);
  // A T-SQL batch holds several statements: each is checked.
  for (const statement of statementsIn(sql, dialect)) {
    for (const tokens of readings(statement, rules)) {
      const list = words(tokens, rules);
      if (setsReadOnly(list, rules)) return 'notAllowed';
      const reason =
        wordRefusal(
          list.filter((token) => token.word),
          rules,
        ) ?? (rules.mysqlSet ? charsetRefusal(list) : null);
      if (reason) return reason;
    }
  }
  return null;
}

export function startupProblems(sql: string, dialect: SqlDialect): StartupProblem[] {
  const rules = rulesFor(dialect);
  const problems: StartupProblem[] = [];
  const statements = splitStatements(sql, dialect).filter(
    (range) => significant(tokenize(range.text, dialect)).length > 0,
  );
  if (sql.length > STARTUP_SQL_MAX_LENGTH) problems.push({ statement: null, reason: 'tooLong', kind: null });
  // A T-SQL batch is one piece but may hold many statements: the limit counts statements.
  if (countStatements(sql, dialect) > STARTUP_SQL_MAX_STATEMENTS)
    problems.push({ statement: null, reason: 'tooManyStatements', kind: null });
  // A whole-text problem: the statements themselves are read past a backslash the server may read otherwise.
  if (rules.settingsDecideBackslash && sql.includes('\\'))
    problems.push({ statement: null, reason: 'backslash', kind: null });
  statements.forEach((range, at) => {
    const { kind, reasons } = classify(range.text, dialect);
    // An executable comment first (nothing else about the statement is certain), then read-only can't be turned off;
    // an engine refusal outranks the generic one. Read or session kinds that aren't destructive pass (a destructive
    // one carries `disablesReadOnly`, the only reason a session can have).
    const reason: StartupProblemReason | null = hasExecutableComment(range.text, rules)
      ? 'executableComment'
      : reasons.includes('disablesReadOnly')
        ? 'disablesReadOnly'
        : (engineRefusal(range.text, dialect) ??
          (kind !== 'read' && kind !== 'session' ? 'notAllowed' : null));
    if (reason) problems.push({ statement: at + 1, reason, kind });
  });
  return problems;
}
