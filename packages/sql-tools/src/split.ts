import { suiteError } from '@suite/contracts';

import { rulesFor, type DialectRules } from './dialects';
import { Lexer } from './lexer';
import { significant, tokenize } from './tokenize';
import type { SqlDialect, StatementRange } from './types';

// The splitter (spec 02 §8, WP 1.4 item 1). It reads tokens from the shared incremental lexer, so a statement ends only
// at a delimiter outside strings, quoted identifiers and comments, and the same code serves the one-shot split and the
// stream. On top of the lexer it knows:
// - Postgres: `;` inside parentheses (psql's rule, for multi-action rules), `BEGIN ATOMIC … END` bodies (with
//   `CASE … END` inside), psql meta-command lines (`\connect …`: a statement of their own), and the data lines that
//   follow `COPY … FROM STDIN` up to `\.` (part of no statement).
// - MySQL/MariaDB: the client-side `DELIMITER` directive. Its line is part of no statement, and statements then end
//   with the active delimiter.
// - SQLite: `CREATE TRIGGER … BEGIN … END` bodies (with `CASE … END` inside).
// - SQL Server: pieces are batches, which end at GO lines only (`batchSeparator`); `GO <count>` is a piece of its own.
// - ClickHouse: `\G` ends a statement as `;` does (the lexer marks it a delimiter), and a heredoc opener nothing closes
//   is known only at the end of the input, so the stream holds the statement until then.
// A range starts at the statement's first token that is not whitespace or a comment, and ends after its last token
// that is not whitespace, before the delimiter. Statements that are only whitespace or comments are dropped.

/** The rest of a GO line after `GO`: nothing but whitespace and a `--` comment; or a count first. */
const GO_LINE = /^[ \t\r]*(?:--.*)?$/;
const GO_COUNT = /^[ \t]+\d+(?=[ \t\r]*(?:--.*)?$)/;

/** Lower-case char codes of the first letters of the words the splitter tracks. */
const TRACKED_INITIALS = [...'abcdefst'].map((letter) => letter.charCodeAt(0));

interface Piece {
  range: StatementRange;
  /** Where the statement's delimiter ends, or `range.end` when there is none. */
  delimiterEnd: number;
}

class Splitter {
  private readonly lexer: Lexer;
  private readonly rules: DialectRules;
  /** The dialect has statements whose words decide where they end: bodies, or COPY's data lines. */
  private readonly tracksWords: boolean;
  /** Absolute offset of the next token. */
  position = 0;

  // The open statement.
  private start = -1;
  private lastEnd = -1;
  private words = 0;
  private first = '';
  private second = '';
  private previous = '';
  private parens = 0;
  private blocks = 0;
  private trigger = false;
  private copyStdin = false;

  constructor(dialect: SqlDialect) {
    this.lexer = new Lexer(dialect, true);
    this.rules = rulesFor(dialect);
    this.tracksWords = this.rules.atomicBodies || this.rules.triggerBodies || this.rules.copy;
  }

  /** The earliest absolute offset whose text is still needed. */
  get keepFrom(): number {
    return this.start >= 0 ? this.start : this.lexer.keepFrom(this.position);
  }

  /** Splits the window `text` (starting at absolute `base`) as far as it can. `final` means no input follows. */
  run(text: string, base: number, final: boolean): Piece[] {
    const lexer = this.lexer;
    lexer.feed(text, base, final);
    const out: Piece[] = [];
    while (this.position < lexer.windowEnd) {
      if (this.start >= 0 && this.plain()) {
        const stop = lexer.skipPlain(this.position);
        if (lexer.plainLast !== -1) this.lastEnd = lexer.plainLast;
        this.position = stop;
        if (stop >= lexer.windowEnd) break;
      }
      if (!lexer.next(this.position)) break;
      const { start, end, type } = lexer;
      if (lexer.isCopyData || type === 'whitespace') {
        this.position = end;
        continue;
      }
      if (this.rules.batchSeparator) {
        if (lexer.lineStart) {
          const go = this.goLine(out, start, end, type);
          if (go === 'wait') break;
          if (go === 'done') continue;
        }
        lexer.lineStart = false;
      }
      if (type === 'comment') {
        if (this.start >= 0) this.lastEnd = end;
        this.position = end;
        continue;
      }
      if (lexer.isDelimiter && this.parens === 0 && this.blocks === 0) {
        this.finish(out, end);
        this.position = end;
        continue;
      }
      if (this.start < 0) {
        const directive = this.directive(out, start, end, type);
        if (directive === 'wait') break;
        if (directive === 'done') continue;
      }
      if (this.start < 0) this.start = start;
      this.lastEnd = end;
      this.track(start, end, type);
      this.position = end;
    }
    if (final && this.position >= lexer.windowEnd) this.finish(out, null);
    return out;
  }

  /**
   * Handles a client directive at a statement's start: a psql meta-command line (Postgres) or `DELIMITER` (MySQL).
   * Returns 'wait' when it may be one but the rest of its line hasn't arrived (`position` stays put).
   */
  private directive(out: Piece[], start: number, end: number, type: string): 'no' | 'done' | 'wait' {
    const lexer = this.lexer;
    const meta = this.rules.metaCommands && type === 'other' && lexer.slice(start, end) === '\\';
    const delimiter =
      this.rules.delimiterDirective &&
      end - start === 9 &&
      type === 'identifier' &&
      lexer.slice(start, end).toUpperCase() === 'DELIMITER';
    if (!meta && !delimiter) return 'no';
    const lineEnd = lexer.lineEnd(end);
    if (lineEnd === -1) return 'wait';
    const line = lexer.slice(start, lineEnd);
    if (meta) {
      const text = line.trimEnd();
      out.push({ range: { start, end: start + text.length, text }, delimiterEnd: start + text.length });
    } else {
      const rest = line.slice(9);
      // `DELIMITER` must be followed by whitespace to be the directive; otherwise it's ordinary text.
      if (rest !== '' && !/^[ \t\r]/.test(rest)) return 'no';
      const next = rest.trim().split(/\s+/)[0];
      if (next) lexer.delimiter = next;
    }
    this.position = lineEnd;
    return 'done';
  }

  /**
   * Handles a GO line, whose `GO` is the token at `start`: ends the open piece, and makes `GO <count>` a piece of its
   * own. Returns 'wait' when the token may be one but the rest of its line hasn't arrived (`position` stays put).
   */
  private goLine(out: Piece[], start: number, end: number, type: string): 'no' | 'done' | 'wait' {
    const lexer = this.lexer;
    if (type !== 'identifier' || end - start !== 2 || lexer.slice(start, end).toUpperCase() !== 'GO')
      return 'no';
    const lineEnd = lexer.lineEnd(end);
    if (lineEnd === -1) return 'wait';
    const rest = lexer.slice(end, lineEnd);
    const count = GO_COUNT.exec(rest)?.[0];
    if (count === undefined && !GO_LINE.test(rest)) return 'no';
    this.finish(out, end);
    if (count !== undefined) {
      const range = { start, end: end + count.length, text: lexer.slice(start, end + count.length) };
      out.push({ range, delimiterEnd: range.end });
    }
    lexer.lineStart = false;
    this.position = lineEnd;
    return 'done';
  }

  /**
   * Whether the rest of the open statement can be skipped as plain text up to the next quote, comment, delimiter or
   * parenthesis (or line break, where GO lines end batches): always in MySQL and generic SQL; in SQL Server except at a
   * line start; in Postgres and SQLite once the first word shows it isn't a CREATE (BEGIN ATOMIC bodies, triggers) or a
   * COPY (FROM STDIN).
   */
  private plain(): boolean {
    // At a line start, a GO line's `GO` may come next.
    if (this.rules.batchSeparator && this.lexer.lineStart) return false;
    if (!this.tracksWords) return true;
    return this.words > 0 && this.first !== 'CREATE' && this.first !== 'COPY';
  }

  /** Follows the words and brackets that decide whether a delimiter ends the statement. */
  private track(start: number, end: number, type: string): void {
    if (type === 'punctuation' && this.rules.parenthesesHoldDelimiter) {
      const char = this.lexer.slice(start, end);
      if (char === '(') this.parens++;
      else if (char === ')') this.parens = Math.max(0, this.parens - 1);
      return;
    }
    if (type !== 'identifier') return;
    this.words++;
    // Only a few words matter here (ATOMIC BEGIN CASE COPY CREATE END FROM STDIN TEMP TEMPORARY TRIGGER): skip the
    // rest without reading them.
    const length = end - start;
    const initial = this.lexer.code0(start) | 32;
    if (length < 3 || length > 9 || !TRACKED_INITIALS.includes(initial)) {
      if (this.words === 1) this.first = '';
      else if (this.words === 2) this.second = '';
      this.previous = '';
      return;
    }
    const word = this.lexer.slice(start, end).toUpperCase();
    if (this.words === 1) this.first = word;
    else if (this.words === 2) this.second = word;
    if (this.rules.atomicBodies) {
      if (word === 'ATOMIC' && this.previous === 'BEGIN') this.blocks++;
      else if (this.blocks > 0 && word === 'CASE') this.blocks++;
      else if (this.blocks > 0 && word === 'END') this.blocks--;
    }
    if (
      this.rules.copy &&
      this.first === 'COPY' &&
      this.parens === 0 &&
      word === 'STDIN' &&
      this.previous === 'FROM'
    ) {
      this.copyStdin = true;
    }
    if (this.rules.triggerBodies) {
      if (
        this.first === 'CREATE' &&
        word === 'TRIGGER' &&
        (this.words === 2 || (this.words === 3 && (this.second === 'TEMP' || this.second === 'TEMPORARY')))
      ) {
        this.trigger = true;
      } else if (this.trigger && (word === 'BEGIN' || word === 'CASE')) {
        this.blocks++;
      } else if (this.trigger && word === 'END' && this.blocks > 0) {
        this.blocks--;
      }
    }
    this.previous = word;
  }

  private finish(out: Piece[], delimiterEnd: number | null): void {
    if (this.start >= 0) {
      const range = {
        start: this.start,
        end: this.lastEnd,
        text: this.lexer.slice(this.start, this.lastEnd),
      };
      out.push({ range, delimiterEnd: delimiterEnd ?? range.end });
      if (this.copyStdin && delimiterEnd !== null) this.lexer.copyPending = true;
    }
    this.start = -1;
    this.lastEnd = -1;
    this.words = 0;
    this.first = '';
    this.second = '';
    this.previous = '';
    this.parens = 0;
    this.blocks = 0;
    this.trigger = false;
    this.copyStdin = false;
  }
}

function pieces(sql: string, dialect: SqlDialect): Piece[] {
  return new Splitter(dialect).run(sql, 0, true);
}

export function splitStatements(sql: string, dialect: SqlDialect): StatementRange[] {
  return pieces(sql, dialect).map((piece) => piece.range);
}

/**
 * The statement at a cursor offset: the statement whose range, including its delimiter, contains the cursor; or the
 * statement that ends on the cursor's line when only whitespace or comments follow it there; otherwise null.
 */
export function statementAt(sql: string, offset: number, dialect: SqlDialect): StatementRange | null {
  const all = pieces(sql, dialect);
  const inside = all.find((piece) => piece.range.start <= offset && offset <= piece.delimiterEnd);
  if (inside) return inside.range;
  const before = all.findLast((piece) => piece.delimiterEnd <= offset);
  if (!before) return null;
  const lineEnd = sql.indexOf('\n', before.delimiterEnd);
  const tail = sql.slice(before.delimiterEnd, lineEnd === -1 ? sql.length : lineEnd);
  const onSameLine = offset <= (lineEnd === -1 ? sql.length : lineEnd);
  return onSameLine && significant(tokenize(tail, dialect)).length === 0 ? before.range : null;
}

const pieceTooLong = (cap: number) =>
  suiteError(
    'INVALID_INPUT',
    `This script has more than ${cap / 1024 / 1024} MB without a GO line. Put GO lines between its statements.`,
  );

/**
 * Splits a script that arrives in chunks (SQL files, restores). Offsets are absolute across chunks, and the result
 * equals `splitStatements` on the whole text. Each chunk is read once; the stream keeps only the unfinished statement
 * (or the unfinished token between statements), so memory is bounded by the largest statement.
 */
export function createStatementStream(dialect: SqlDialect): {
  push(chunk: string): StatementRange[];
  end(): StatementRange[];
} {
  const splitter = new Splitter(dialect);
  const cap = rulesFor(dialect).maxPieceBytes;
  let buffer = '';
  let base = 0;
  let ended = false;
  const step = (final: boolean): StatementRange[] => {
    const out = splitter.run(buffer, base, final);
    const keep = Math.min(splitter.keepFrom, base + buffer.length);
    if (keep > base) {
      buffer = buffer.slice(keep - base);
      base = keep;
    }
    // UTF-16 bytes: what the stream holds is the open piece.
    if (
      cap !== null &&
      [buffer, ...out.map((piece) => piece.range.text)].some((text) => text.length * 2 > cap)
    )
      throw pieceTooLong(cap);
    return out.map((piece) => piece.range);
  };
  return {
    push(chunk) {
      if (ended) throw suiteError('INTERNAL', 'The statement stream has ended');
      buffer += chunk;
      return step(false);
    },
    end() {
      if (ended) return [];
      ended = true;
      const out = step(true);
      buffer = '';
      return out;
    },
  };
}
