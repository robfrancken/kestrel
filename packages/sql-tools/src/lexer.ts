import type { SqlDialect, Token } from './types';

// The one lexer behind `tokenize`, the splitter and the classifier. It is incremental: it reads a window of the input
// (`feed`), and `next` reports when a token can't be decided without more of it, so the stream can wait for the next
// chunk and resume at the same token. Long tokens (strings, comments, dollar quotes, COPY data lines) remember how far
// they got, so a token spread over many chunks is still read once. Offsets are absolute.

const KEYWORDS = new Set(
  (
    'ADD ALL ALTER ANALYZE ANALYSE AND AS ASC ATOMIC BEGIN BETWEEN BY CALL CASCADE CASE CHECK CLUSTER COLUMN COMMENT ' +
    'COMMIT CONSTRAINT COPY CREATE CROSS DATABASE DEFAULT DELETE DELIMITER DESC DESCRIBE DISTINCT DO DROP ELSE END ' +
    'EXCEPT EXEC EXISTS EXPLAIN FALSE FOR FOREIGN FROM FULL FUNCTION GRANT GROUP HAVING IF IN INDEX INNER INSERT ' +
    'INTERSECT INTO IS JOIN KEY LEFT LIKE LIMIT LOAD LOCK MERGE NOT NULL OFFSET ON OR ORDER OUTER PRAGMA PRIMARY ' +
    'PROCEDURE REFERENCES REFRESH REINDEX RELEASE RENAME REPLACE RETURNING REVOKE RIGHT ROLLBACK SAVEPOINT SCHEMA ' +
    'SELECT SET SHOW START TABLE THEN TO TRANSACTION TRIGGER TRUE TRUNCATE UNION UNIQUE UPDATE USE USING VACUUM ' +
    'VALUES VIEW WHEN WHERE WITH'
  ).split(' '),
);

const WORD = /[\p{L}_][\p{L}\p{N}_$]*/uy;
const NUMBER = /(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/y;
const OPERATOR = /::|<>|<=|>=|!=|\|\||->>|->|[-+*/%<>=~!^&|]/y;
const NAMED_PARAMETER = /[:@$][\p{L}_][\p{L}\p{N}_]*|\?\d*/uy;
const MYSQL_VARIABLE = /@@?[\p{L}_][\p{L}\p{N}_.$]*/uy;
const TAG_CHAR = /[\p{L}\p{N}_]/u;

/** Thrown inside the lexer when the token at hand needs input beyond the window. */
const MORE = new Error('more input needed');

const enum Long {
  Line,
  Block,
  Quoted,
  Bracket,
  Dollar,
  CopyLine,
}

interface Partial {
  kind: Long;
  start: number;
  /** Where scanning resumes. */
  pos: number;
  type: Token['type'];
  depth: number;
  /** The closing quote character, dollar tag or (for COPY lines) the line's first characters. */
  close: string;
  escapes: boolean;
}

const isSpace = (code: number): boolean =>
  code === 32 ||
  (code >= 9 && code <= 13) ||
  code === 0xa0 ||
  code === 0xfeff ||
  (code > 0x7f && /\s/.test(String.fromCharCode(code)));
const isDigit = (code: number): boolean => code >= 48 && code <= 57;

export class Lexer {
  readonly mysql: boolean;
  readonly mariadb: boolean;
  readonly postgres: boolean;
  readonly sqlite: boolean;
  /** The splitter's statement delimiter (MySQL `DELIMITER`); `;` otherwise. */
  delimiter = ';';
  /** Set by the splitter after `COPY … FROM STDIN`: data lines start after the next newline. */
  copyPending = false;
  private copyData = false;
  /** Inside a MySQL/MariaDB executable comment (`/*!50003 … *\/`), whose content is code. */
  private executable = false;
  private partial: Partial | null = null;

  private text = '';
  private base = 0;
  /** Absolute end of the window. */
  private limit = 0;
  private final = true;

  // The last token `next` read.
  start = 0;
  end = 0;
  type: Token['type'] = 'other';
  /** The token is the active statement delimiter (splitter only). */
  isDelimiter = false;
  /** The token is a line of COPY data, which belongs to no statement. */
  isCopyData = false;

  constructor(
    dialect: SqlDialect,
    private readonly splitting: boolean,
  ) {
    this.mariadb = dialect === 'mariadb';
    this.mysql = dialect === 'mysql' || this.mariadb;
    this.postgres = dialect === 'postgres';
    this.sqlite = dialect === 'sqlite';
  }

  /** Sets the window: `text` starts at absolute offset `base`. `final` means no more input follows it. */
  feed(text: string, base: number, final: boolean): void {
    this.text = text;
    this.base = base;
    this.final = final;
    // A trailing high surrogate waits for its pair, so a code point is never cut in two.
    const last = text.charCodeAt(text.length - 1);
    this.limit = base + text.length - (!final && last >= 0xd800 && last <= 0xdbff ? 1 : 0);
  }

  /** Absolute end of the usable window. */
  get windowEnd(): number {
    return this.limit;
  }

  /** The earliest absolute offset the lexer still needs text from, when a token at `at` is pending. */
  keepFrom(at: number): number {
    const partial = this.partial;
    if (!partial) return at;
    // A comment or a COPY data line belongs to no statement, so only the part still to scan is needed.
    if (partial.type === 'comment' || partial.kind === Long.CopyLine) return partial.pos;
    return partial.start;
  }

  slice(from: number, to: number): string {
    return this.text.slice(from - this.base, to - this.base);
  }

  /** The absolute offset of the next `\n` at or after `from`, the window's end when `final`, or -1 if unknown yet. */
  lineEnd(from: number): number {
    const index = this.text.indexOf('\n', from - this.base);
    if (index !== -1 && index + this.base < this.limit) return index + this.base;
    return this.final ? this.limit : -1;
  }

  /** Reads the token at `at` into `start`/`end`/`type`. Returns false when it needs more input (never when final). */
  next(at: number): boolean {
    try {
      this.lex(at);
      return true;
    } catch (error) {
      if (error === MORE) return false;
      throw error;
    }
  }

  /** The char code at absolute `at`; -1 past the end of final input; throws MORE past the window otherwise. */
  private code(at: number): number {
    if (at < this.limit) return this.text.charCodeAt(at - this.base);
    if (this.final) return -1;
    throw MORE;
  }

  /** Length of a sticky regex match at `at` (0 if none). A match reaching the window's end needs more input. */
  private match(pattern: RegExp, at: number): number {
    pattern.lastIndex = at - this.base;
    const found = pattern.exec(this.text);
    if (!found) return 0;
    const length = found[0].length;
    if (at + length >= this.limit && !this.final) throw MORE;
    return length;
  }

  private token(type: Token['type'], end: number): void {
    this.type = type;
    this.end = end;
  }

  private lex(at: number): void {
    this.start = at;
    this.isDelimiter = false;
    this.isCopyData = false;
    const partial = this.partial;
    if (partial) {
      this.start = partial.start;
      this.resume(partial);
      return;
    }
    if (this.copyData) {
      this.long({
        kind: Long.CopyLine,
        start: at,
        pos: at,
        type: 'other',
        depth: 0,
        close: '',
        escapes: false,
      });
      return;
    }
    const char = this.code(at);

    if (this.splitting && this.delimiter !== ';' && char === this.delimiter.charCodeAt(0)) {
      let length = 1;
      while (length < this.delimiter.length && this.code(at + length) === this.delimiter.charCodeAt(length))
        length++;
      if (length === this.delimiter.length) {
        this.isDelimiter = true;
        this.token('punctuation', at + length);
        return;
      }
    }

    if (isSpace(char)) {
      let end = at + 1;
      while (end < this.limit && isSpace(this.text.charCodeAt(end - this.base))) {
        if (this.copyPending && this.text.charCodeAt(end - 1 - this.base) === 10) break;
        end++;
      }
      if (this.copyPending && this.text.charCodeAt(end - 1 - this.base) === 10) {
        this.copyPending = false;
        this.copyData = true;
      }
      this.token('whitespace', end);
      return;
    }

    if (this.executable && char === 42 && this.code(at + 1) === 47) {
      this.executable = false;
      this.token('other', at + 2);
      return;
    }

    // Line comments: `--` (MySQL needs whitespace or a control character after it) and MySQL's `#`.
    if (char === 45 && this.code(at + 1) === 45) {
      const after = this.mysql ? this.code(at + 2) : 0;
      if (!this.mysql || after <= 32) {
        this.long({
          kind: Long.Line,
          start: at,
          pos: at + 2,
          type: 'comment',
          depth: 0,
          close: '',
          escapes: false,
        });
        return;
      }
    }
    if (char === 35 && this.mysql) {
      this.long({
        kind: Long.Line,
        start: at,
        pos: at + 1,
        type: 'comment',
        depth: 0,
        close: '',
        escapes: false,
      });
      return;
    }

    if (char === 47 && this.code(at + 1) === 42) {
      if (this.mysql && !this.executable) {
        const third = this.code(at + 2);
        const versioned = third === 33 ? 3 : this.mariadb && third === 77 && this.code(at + 3) === 33 ? 4 : 0;
        if (versioned) {
          let end = at + versioned;
          while (isDigit(this.code(end))) end++;
          this.executable = true;
          this.token('other', end);
          return;
        }
      }
      this.long({
        kind: Long.Block,
        start: at,
        pos: at + 2,
        type: 'comment',
        depth: 1,
        close: '',
        escapes: false,
      });
      return;
    }

    if (char === 39) {
      this.quoted(at, at + 1, "'", this.mysql, 'string');
      return;
    }
    if ((char === 69 || char === 101) && this.postgres && this.code(at + 1) === 39) {
      this.quoted(at, at + 2, "'", true, 'string');
      return;
    }
    if (char === 34) {
      this.quoted(at, at + 1, '"', this.mysql, this.mysql ? 'string' : 'quotedIdentifier');
      return;
    }
    if (char === 96 && !this.postgres) {
      this.quoted(at, at + 1, '`', false, 'quotedIdentifier');
      return;
    }
    if (char === 91 && this.sqlite) {
      this.long({
        kind: Long.Bracket,
        start: at,
        pos: at + 1,
        type: 'quotedIdentifier',
        depth: 0,
        close: ']',
        escapes: false,
      });
      return;
    }

    if (char === 36 && this.postgres) {
      const next = this.code(at + 1);
      if (isDigit(next)) {
        let end = at + 2;
        while (isDigit(this.code(end))) end++;
        this.token('parameter', end);
        return;
      }
      let end = at + 1;
      while (end - at < 64 && TAG_CHAR.test(String.fromCharCode(Math.max(0, this.code(end))))) end++;
      if (this.code(end) === 36) {
        const tag = this.slice(at, end + 1);
        this.long({
          kind: Long.Dollar,
          start: at,
          pos: end + 1,
          type: 'string',
          depth: 0,
          close: tag,
          escapes: false,
        });
        return;
      }
      this.token('other', at + 1);
      return;
    }

    if (char === 64 && this.mysql) {
      const length = this.match(MYSQL_VARIABLE, at);
      if (length) {
        this.token('identifier', at + length);
        return;
      }
    }
    if (char === 63 || (!this.postgres && !this.mysql && (char === 58 || char === 64 || char === 36))) {
      const length = this.match(NAMED_PARAMETER, at);
      if (length) {
        this.token('parameter', at + length);
        return;
      }
    }

    const number = this.match(NUMBER, at);
    if (number) {
      this.token('number', at + number);
      return;
    }
    let word = this.match(WORD, at);
    if (word) {
      // The mysql client ends a statement at its delimiter even inside a word (`END$$`).
      if (this.splitting && this.delimiter !== ';') {
        const cut = this.slice(at, at + word).indexOf(this.delimiter);
        if (cut > 0) word = cut;
      }
      const text = this.slice(at, at + word);
      this.token(word <= 12 && KEYWORDS.has(text.toUpperCase()) ? 'keyword' : 'identifier', at + word);
      return;
    }
    if (
      char === 59 ||
      char === 44 ||
      char === 40 ||
      char === 41 ||
      char === 46 ||
      char === 91 ||
      char === 93 ||
      char === 123 ||
      char === 125
    ) {
      this.isDelimiter = this.splitting && char === 59 && this.delimiter === ';';
      this.token('punctuation', at + 1);
      return;
    }
    const operator = this.match(OPERATOR, at);
    if (operator) {
      this.token('operator', at + operator);
      return;
    }
    this.token('other', at + (char >= 0xd800 && char <= 0xdbff && at + 1 < this.limit ? 2 : 1));
  }

  private quoted(start: number, pos: number, quote: string, escapes: boolean, type: Token['type']): void {
    this.long({ kind: Long.Quoted, start, pos, type, depth: 0, close: quote, escapes });
  }

  private long(partial: Partial): void {
    this.resume(partial);
  }

  /** Scans a long token from `partial.pos`. Saves its progress and throws MORE when the window runs out. */
  private resume(partial: Partial): void {
    const text = this.text;
    const base = this.base;
    const limit = this.limit - base;
    let i = partial.pos - base;
    const pause = (at: number): never => {
      partial.pos = at + base;
      this.partial = partial;
      throw MORE;
    };
    const finish = (end: number): void => {
      this.partial = null;
      this.token(partial.type, end + base);
    };
    switch (partial.kind) {
      case Long.Line: {
        const newline = text.indexOf('\n', i);
        if (newline !== -1 && newline < limit) return finish(newline);
        return this.final ? finish(limit) : pause(limit);
      }
      case Long.Bracket: {
        const close = text.indexOf(']', i);
        if (close !== -1 && close < limit) return finish(close + 1);
        return this.final ? finish(limit) : pause(limit);
      }
      case Long.Dollar: {
        const close = text.indexOf(partial.close, i);
        if (close !== -1 && close + partial.close.length <= limit)
          return finish(close + partial.close.length);
        return this.final ? finish(limit) : pause(Math.max(i, limit - partial.close.length + 1));
      }
      case Long.Block: {
        let depth = partial.depth;
        while (i < limit) {
          const char = text.charCodeAt(i);
          if (char === 42 || (char === 47 && this.postgres)) {
            if (i + 1 >= limit) {
              if (this.final) break;
              partial.depth = depth;
              return pause(i);
            }
            const next = text.charCodeAt(i + 1);
            if (char === 42 && next === 47) {
              i += 2;
              if (--depth === 0) return finish(i);
              continue;
            }
            if (char === 47 && next === 42) {
              i += 2;
              depth++;
              continue;
            }
          }
          i++;
        }
        partial.depth = depth;
        return this.final ? finish(limit) : pause(limit);
      }
      case Long.Quoted: {
        const quote = partial.close.charCodeAt(0);
        while (i < limit) {
          const char = text.charCodeAt(i);
          if (char === 92 && partial.escapes) {
            if (i + 1 >= limit && !this.final) return pause(i);
            i += 2;
            continue;
          }
          if (char === quote) {
            if (i + 1 >= limit && !this.final) return pause(i);
            if (text.charCodeAt(i + 1) === quote && i + 1 < limit) {
              i += 2;
              continue;
            }
            return finish(i + 1);
          }
          i++;
        }
        return this.final ? finish(limit) : pause(limit);
      }
      case Long.CopyLine: {
        this.isCopyData = true;
        const newline = text.indexOf('\n', i);
        const found = newline !== -1 && newline < limit;
        const end = found ? newline + 1 : this.final ? limit : -1;
        // `close` keeps the line's first characters across windows: enough to recognise the end marker `\.`.
        partial.close = (partial.close + text.slice(i, end === -1 ? limit : end)).slice(0, 4);
        if (end === -1) return pause(limit);
        if (/^\\\.\r?\n?$/.test(partial.close) || !found) this.copyData = false;
        return finish(end);
      }
    }
  }
}
