import { tokenize, type SqlDialect } from '@suite/sql-tools';

import { dialectForDriver } from '#app/shared/lens';

// Hand-off #2 (query-lens design amendment 5): where a failing statement went wrong, from its exception message, for
// the marker in the database applet's tab. Best effort: each database names the place its own way (Postgres a line
// and a caret, MySQL and MariaDB the text from the error on, SQLite the token it stopped at, and all of them the name
// of an unknown table or column), and a place that can't be found in the statement gives no marker rather than a
// wrong one. The message is the run's own text, so it is read in linear time and only its first MESSAGE_LIMIT
// characters, which hold every driver's place.

/** libpq's error position: `LINE n: ` and that line as Postgres received it, then a caret under the error. */
const CARET = /^(LINE (\d+): )(.*)\n( *)\^/m;
/** How much of a message is read: the driver's own text, a place included, comes well within it. */
const MESSAGE_LIMIT = 4096;
/**
 * MySQL's and MariaDB's syntax error, ` near '<text>' at line <n>`: the statement from the error on, cut at about 80
 * characters. The text can hold quotes of its own, so it runs to the last `' at line`.
 */
const NEAR_START = " near '";
const NEAR_END = "' at line ";
/** SQLite's syntax error, `near "<token>": syntax error`: the token it stopped at. */
const SQLITE_START = 'near "';
const SQLITE_END = '": syntax error';
/** The unknown-object errors, which say which name is wrong; MySQL's table comes as `db.name`. */
const MYSQL_UNKNOWN = [/Table '([^']+)' doesn't exist/, /Unknown column '([^']+)' in /];
const SQLITE_UNKNOWN = [/no such table: (\S+)/, /no such column: (\S+)/];

/** A character that continues a word, for the whole-word search. */
const WORD = '[\\p{L}\\p{N}_$]';
const WORD_CHAR = new RegExp(WORD, 'u');

/**
 * Where a failing statement went wrong, best effort, from its exception message: an offset into `sql`, or null when
 * the message doesn't say (or what it says can't be found in `sql`).
 */
export function failingSqlPosition(input: {
  message: string;
  sql: string;
  driver: string | undefined;
}): number | null {
  const message = withoutTail(input.message);
  const { sql } = input;
  const dialect = dialectForDriver(input.driver);
  switch (dialect) {
    // dialectForDriver never gives CockroachDB's or Redshift's dialect; they would read as Postgres (WP 5.6).
    case 'postgres':
    case 'cockroachdb':
    case 'redshift':
      return caretPosition(message, sql);
    case 'mysql':
    case 'mariadb': {
      const near = nearText(message);
      return near ? nearPosition(near, sql) : namePosition(message, sql, dialect, MYSQL_UNKNOWN);
    }
    case 'sqlite': {
      const token = sqliteToken(message);
      return token ? wordPosition(sql, dialect, token) : namePosition(message, sql, dialect, SQLITE_UNKNOWN);
    }
    // The code applet's PHP drivers never name DuckDB (WP 5.4).
    // Nor SQL Server's dialect: dialectForDriver reads Laravel's sqlsrv as generic (WP 5.3).
    // Nor ClickHouse's (WP 5.5): Laravel ships no ClickHouse driver, and its errors name no position this reads.
    case 'duckdb':
    case 'sqlserver':
    case 'clickhouse':
    case 'generic':
      return null;
  }
}

/**
 * The driver's message, at most MESSAGE_LIMIT characters of it, without Laravel's tail: ` (Connection: …, SQL: …)`
 * from Laravel 10, ` (SQL: …)` before. The tail's SQL has the values inlined, and a value can hold anything, a fake
 * place included.
 */
function withoutTail(message: string): string {
  const head = message.slice(0, MESSAGE_LIMIT);
  const cuts = [head.indexOf(' (Connection: '), head.indexOf(' (SQL: ')].filter((at) => at >= 0);
  return cuts.length === 0 ? head : head.slice(0, Math.min(...cuts));
}

/** MySQL's near text and line, found with indexOf (a pattern would backtrack over each ` near '` in turn). */
function nearText(message: string): { text: string; line: number } | null {
  const start = message.indexOf(NEAR_START);
  const end = message.lastIndexOf(NEAR_END);
  if (start < 0 || end < start + NEAR_START.length) return null;
  const line = /^\d+/.exec(message.slice(end + NEAR_END.length))?.[0];
  return line === undefined
    ? null
    : { text: message.slice(start + NEAR_START.length, end), line: Number(line) };
}

/** SQLite's token: between the `near "` closest before the first `": syntax error` and that end. */
function sqliteToken(message: string): string | null {
  const end = message.indexOf(SQLITE_END);
  const start = end < 0 ? -1 : message.lastIndexOf(SQLITE_START, end);
  return start < 0 || end <= start + SQLITE_START.length
    ? null
    : message.slice(start + SQLITE_START.length, end);
}

/** Postgres: the caret's column on line n, mapped from the text Postgres received back to `sql`. */
function caretPosition(message: string, sql: string): number | null {
  const [, prefix = '', line = '', shown = '', spaces = ''] = CARET.exec(message) ?? [];
  const received = receivedLine(sql, Number(line));
  if (!received) return null;
  // libpq shows about 60 columns around the error, marking each cut end with `...`; the caret counts a leading one.
  const cut = shown.startsWith('...');
  const part = (cut ? shown.slice(3) : shown).replace(/\.\.\.$/, '');
  const from = cut ? received.text.indexOf(part) : received.text.startsWith(part) ? 0 : -1;
  const column = spaces.length - prefix.length - (cut ? 3 : 0);
  if (from < 0 || column < 0) return null;
  return received.offsets[from + column] ?? null;
}

/**
 * Line `n` of `sql` as Postgres received it, and the `sql` offset behind each of its characters, plus one for the
 * line's end: PDO numbered the `?` placeholders `$1`, `$2`, … across the whole statement and turned each `??` escape
 * into a `?`, and libpq shows a tab as a space.
 */
function receivedLine(sql: string, n: number): { text: string; offsets: number[] } | null {
  const line = lineRange(sql, n);
  if (!line) return null;
  const rewrites = pdoRewrites(sql);
  let text = '';
  const offsets: number[] = [];
  for (let at = line.start; at < line.end;) {
    const rewrite = rewrites.get(at);
    const piece = rewrite?.text ?? sql.charAt(at).replace('\t', ' ');
    text += piece;
    for (let i = 0; i < piece.length; i++) offsets.push(at);
    at += rewrite?.length ?? 1;
  }
  offsets.push(line.end);
  return { text, offsets };
}

/**
 * PDO's rewrite of a statement for Postgres, by `sql` offset: the k-th `?` placeholder becomes `$k` and a `??` escape
 * a `?`. Read from the tokens, so a `?` in a string literal, a quoted identifier or a comment isn't counted.
 */
function pdoRewrites(sql: string): Map<number, { length: number; text: string }> {
  const marks = tokenize(sql, 'postgres').filter((token) => token.type === 'parameter' && token.text === '?');
  const starts = new Set(marks.map((mark) => mark.start));
  const rewrites = new Map<number, { length: number; text: string }>();
  let number = 0;
  let escaped = -1;
  for (const mark of marks) {
    if (mark.start === escaped) continue;
    if (starts.has(mark.end)) {
      rewrites.set(mark.start, { length: 2, text: '?' });
      escaped = mark.end;
    } else {
      rewrites.set(mark.start, { length: 1, text: `$${++number}` });
    }
  }
  return rewrites;
}

/**
 * MySQL and MariaDB: the near text, searched for from the start of its line. The server often received the values
 * inlined where `sql` has `?`, so the longest prefix of the text that is there wins, down to its first word. A prefix
 * that is there means every shorter one is too, so the longest is found by halving. An empty near text means the
 * statement ended too soon.
 */
function nearPosition(near: { text: string; line: number }, sql: string): number | null {
  if (near.text === '') return Math.min(sql.trimEnd().length + 1, sql.length);
  const start = lineRange(sql, near.line)?.start;
  if (start === undefined) return null;
  const found = (length: number): number => sql.indexOf(near.text.slice(0, length), start);
  let low = /^\s*\S+/.exec(near.text)?.[0].length ?? near.text.length;
  if (found(low) < 0) return null;
  let high = near.text.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (found(middle) >= 0) low = middle;
    else high = middle - 1;
  }
  return found(low);
}

/** An unknown table or column one of `patterns` names: the name (without its schema) as a word in `sql`. */
function namePosition(message: string, sql: string, dialect: SqlDialect, patterns: RegExp[]): number | null {
  for (const pattern of patterns) {
    const name = pattern.exec(message)?.[1];
    if (name) return wordPosition(sql, dialect, name.slice(name.lastIndexOf('.') + 1));
  }
  return null;
}

/**
 * The first place `word` stands on its own in `sql` (any case), not inside a string literal or a comment: a name in
 * one is no reference to the table or column. A quoted identifier is searched inside its quotes.
 */
function wordPosition(sql: string, dialect: SqlDialect, word: string): number | null {
  if (!word) return null;
  const before = WORD_CHAR.test(word.charAt(0)) ? `(?<!${WORD})` : '';
  const after = WORD_CHAR.test(word.charAt(word.length - 1)) ? `(?!${WORD})` : '';
  const pattern = new RegExp(before + word.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&') + after, 'giu');
  const quoted = tokenize(sql, dialect).filter(
    (token) => token.type === 'string' || token.type === 'comment',
  );
  // Matches and tokens both come in order, so one pass over each finds the token a match falls in.
  let next = 0;
  for (const match of sql.matchAll(pattern)) {
    while (next < quoted.length && quoted[next]!.end <= match.index) next++;
    const token = quoted[next];
    if (!(token && token.start < match.index && match.index < token.end)) return match.index;
  }
  return null;
}

/** Line `n` (from 1) of `sql`, its end exclusive of the line break; null when `sql` has no such line. */
function lineRange(sql: string, n: number): { start: number; end: number } | null {
  if (!Number.isInteger(n) || n < 1) return null;
  const breaks = /\r\n?|\n/g;
  let start = 0;
  for (let line = 1; line < n; line++) {
    const found = breaks.exec(sql);
    if (!found) return null;
    start = found.index + found[0].length;
  }
  const end = breaks.exec(sql)?.index ?? sql.length;
  return { start, end };
}
