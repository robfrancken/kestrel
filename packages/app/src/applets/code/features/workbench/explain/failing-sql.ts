import { tokenize, type SqlDialect } from '@suite/sql-tools';

import { dialectForDriver } from '../lens';

// Hand-off #2 (query-lens design amendment 5): where a failing statement went wrong, from its exception message, for
// the marker in the database applet's tab. Best effort: each database names the place its own way (Postgres a line
// and a caret, MySQL and MariaDB the text from the error on, SQLite the token it stopped at, and all of them the name
// of an unknown table or column), and a place that can't be found in the statement gives no marker rather than a
// wrong one.

/** libpq's error position: `LINE n: ` and that line as Postgres received it, then a caret under the error. */
const CARET = /^(LINE (\d+): )(.*)\n( *)\^/m;
/**
 * MySQL's and MariaDB's syntax error: the statement from the error on, cut at about 80 characters. Greedy, as the
 * text can hold quotes of its own.
 */
const NEAR = / near '([\s\S]*)' at line (\d+)/;
/** SQLite's syntax error: the token it stopped at. */
const SQLITE_NEAR = /near "([\s\S]+?)": syntax error/;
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
    case 'postgres':
      return caretPosition(message, sql);
    case 'mysql':
    case 'mariadb':
      return NEAR.test(message)
        ? nearPosition(message, sql)
        : namePosition(message, sql, dialect, MYSQL_UNKNOWN);
    case 'sqlite': {
      const token = SQLITE_NEAR.exec(message)?.[1];
      return token ? wordPosition(sql, dialect, token) : namePosition(message, sql, dialect, SQLITE_UNKNOWN);
    }
    case 'generic':
      return null;
  }
}

/**
 * The driver's message without Laravel's `(Connection: …, SQL: …)` tail: the tail's SQL has the values inlined, and
 * a value can hold anything, a fake place included.
 */
function withoutTail(message: string): string {
  const at = message.indexOf(' (Connection: ');
  return at < 0 ? message : message.slice(0, at);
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
 * inlined where `sql` has `?`, so shorter prefixes of the text are tried too, down to its first word. An empty near
 * text means the statement ended too soon.
 */
function nearPosition(message: string, sql: string): number | null {
  const [, near = '', line = ''] = NEAR.exec(message) ?? [];
  if (near === '') return Math.min(sql.trimEnd().length + 1, sql.length);
  const start = lineRange(sql, Number(line))?.start;
  if (start === undefined) return null;
  const shortest = /^\s*\S+/.exec(near)?.[0].length ?? near.length;
  for (let length = near.length; length >= shortest; length--) {
    const at = sql.indexOf(near.slice(0, length), start);
    if (at >= 0) return at;
  }
  return null;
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
  for (const match of sql.matchAll(pattern)) {
    if (!quoted.some((token) => token.start < match.index && match.index < token.end)) return match.index;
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
