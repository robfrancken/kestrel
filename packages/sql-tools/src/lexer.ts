import { rulesFor } from './dialects';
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
const NUMBER = /0[xX][\da-fA-F]+|0[bB][01]+|0[oO][0-7]+|(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/y;
/** T-SQL's numbers (`numbersEndAtDigits`): `0x` with no digits is an empty binary, and `1e` with none a float. */
const TSQL_NUMBER = /0[xX][\da-fA-F]*|(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d*)?/y;
/** T-SQL's pseudo-columns: the only words that start with `$`. */
const PSEUDO_COLUMNS = new Set([
  'ACTION',
  'IDENTITY',
  'ROWGUID',
  'NODE_ID',
  'EDGE_ID',
  'FROM_ID',
  'TO_ID',
  'PARTITION',
]);
const OPERATOR = /::|<>|<=|>=|!=|\|\||->>|->|[-+*/%<>=~!^&|]/y;
const NAMED_PARAMETER = /[:@$][\p{L}_][\p{L}\p{N}_]*|\?\d*/uy;
const MYSQL_VARIABLE = /@@?[\p{L}_][\p{L}\p{N}_.$]*/uy;
/** T-SQL's temporary tables: `#t`, `##t`. */
const HASH_NAME = /#[\p{L}\p{N}_@#$]+/uy;
/** Postgres identifiers: ASCII letters, `_` and every non-ASCII character, then digits and `$` too. */
const PG_WORD = /[A-Za-z_\u0080-\uffff][A-Za-z0-9_$\u0080-\uffff]*/y;
/** Postgres dollar-quote tag characters (an identifier without `$`; no length limit). */
const isTagChar = (code: number): boolean =>
  (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || isDigit(code) || code >= 0x80;
/** ClickHouse's word characters (`isWordCharASCII`): its heredoc tags, and what follows `$` in a name. */
const isAsciiWordChar = (code: number): boolean => isWordStart(code) || isDigit(code);

/** Thrown inside the lexer when the token at hand needs input beyond the window. */
const MORE = new Error('more input needed');

const enum Long {
  Line,
  Block,
  Quoted,
  /** Ends at the first `close`: a dollar quote, or a Unicode-quoted string or name. */
  Dollar,
  /** A ClickHouse heredoc: as Dollar, but one the final input never closes was no heredoc. */
  Heredoc,
  /**
   * A `$…$` whose tag ClickHouse 25.8 and later refuse but 25.3–25.7 take (anything up to the next `$`): `close` is ''
   * until the next `$` is found, then the opener. It is an `other` token when the opener comes again (an older server
   * reads a heredoc there), and otherwise no token at all.
   */
  OldHeredoc,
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
const isWordStart = (code: number): boolean =>
  (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95;
const isWordPart = (code: number): boolean => isWordStart(code) || isDigit(code) || code === 36;

/**
 * Upper case for matching keywords and names: ASCII letters only, as the servers match them. Full Unicode folding
 * would read `ſelect` as SELECT and `sp_helpındex` as SP_HELPINDEX (review of WP 5.3 PR 2). CockroachDB does fold
 * `İ`, `ı` and the Kelvin sign to ASCII; the classifier reads a word with one both ways (`DialectRules.foldsToAscii`).
 */
export const asciiUpper = (text: string): string =>
  /[\u0080-\uffff]/.test(text) ? text.replace(/[a-z]+/g, (run) => run.toUpperCase()) : text.toUpperCase();

export class Lexer {
  // The dialect's rules (src/dialects), copied into fields for the hot loops.
  private readonly backtickIdentifiers: boolean;
  private readonly bracketIdentifiers: boolean;
  private readonly doubleQuotedStrings: boolean;
  private readonly backslashEscapes: boolean;
  private readonly escapeStrings: boolean;
  private readonly bytesLiterals: boolean;
  private readonly bitStrings: boolean;
  private readonly dollarQuotes: boolean;
  private readonly heredocs: boolean;
  private readonly dollarNames: boolean;
  private readonly identifierEscapes: boolean;
  private readonly unicodeQuotes: boolean;
  private readonly asciiWords: boolean;
  private readonly hashComments: boolean;
  private readonly hashCommentNeedsSpace: boolean;
  private readonly slashComments: boolean;
  private readonly verticalDelimiter: boolean;
  private readonly dashCommentNeedsSpace: boolean;
  private readonly nestedComments: boolean;
  private readonly userVariables: boolean;
  private readonly hashIdentifiers: boolean;
  private readonly nationalStrings: boolean;
  private readonly moneyLiterals: boolean;
  /** NUMBER, or TSQL_NUMBER with `numbersEndAtDigits`. */
  private readonly number: RegExp;
  /** `;` ends the splitter's piece. */
  private readonly semicolonEnds: boolean;
  private readonly unicodeIdentifiers: boolean;
  /** Non-ASCII spaces that separate words even with `unicodeIdentifiers` (DuckDB's). */
  private readonly extraSpaces: ReadonlySet<number>;
  /** A whitespace character: `isSpace`, or with `extraSpaces`, ASCII whitespace and those. */
  private readonly blank: (code: number) => boolean;
  /** Executable comments are read as code. */
  private readonly codeComments: boolean;
  /** MariaDB's `/*M!` opens an executable comment too. */
  private readonly mariadbComments: boolean;
  /** ASCII characters that start a named parameter. */
  private readonly parameterStarts = new Uint8Array(128);
  /** The splitter's statement delimiter (MySQL `DELIMITER`); `;` otherwise. */
  delimiter = ';';
  /**
   * Splitting only: nothing but whitespace since the last line break or the start. The lexer sets it when it skips a
   * line break; the splitter clears it when it takes any other token. Only `batchSeparator` dialects keep it: their
   * `skipPlain` stops at every line break, and the splitter calls it only while this is false.
   */
  lineStart = true;
  /** Set by the splitter after `COPY … FROM STDIN`: data lines start after the next newline. */
  copyPending = false;
  private copyData = false;
  /** Inside a MySQL/MariaDB executable comment (`/*!50003 … *\/`), whose content is code. */
  private executable = false;
  private partial: Partial | null = null;
  private readonly pending: Partial = {
    kind: Long.Line,
    start: 0,
    pos: 0,
    type: 'comment',
    depth: 0,
    close: '',
    escapes: false,
  };

  private text = '';
  private base = 0;
  /** Absolute end of the window. */
  private limit = 0;
  private final = true;

  /** Characters that stop `skipPlain` (ASCII only). */
  private readonly stops = new Uint8Array(128);
  /** `skipPlain` state carried to the next window: where its word or number run ended (-1 if none), its start, and
   * whether it started with a digit. */
  private plainRunEnd = -1;
  private plainRunStart = -1;
  private plainRunDigit = false;
  /** After `skipPlain`: the end of the last non-whitespace character it skipped, or -1. */
  plainLast = -1;

  // The last token `next` read.
  start = 0;
  end = 0;
  type: Token['type'] = 'other';
  /** The token is the active statement delimiter (splitter only). */
  isDelimiter = false;
  /** The token is a line of COPY data, which belongs to no statement. */
  isCopyData = false;
  /** The token is a string, quoted name or block comment that the end of the final input cut off unclosed. */
  unclosed = false;

  constructor(
    dialect: SqlDialect,
    private readonly splitting: boolean,
    /** False reads MySQL executable comments (`/*!50003 … *\/`) as plain comments, as an older server would. */
    executableComments = true,
  ) {
    const rules = rulesFor(dialect);
    this.backtickIdentifiers = rules.backtickIdentifiers;
    this.bracketIdentifiers = rules.bracketIdentifiers;
    this.doubleQuotedStrings = rules.doubleQuotedStrings;
    this.backslashEscapes = rules.backslashEscapes;
    this.escapeStrings = rules.escapeStrings;
    this.bytesLiterals = rules.bytesLiterals;
    this.bitStrings = rules.bitStrings;
    this.dollarQuotes = rules.dollarQuotes;
    this.heredocs = rules.heredocs;
    this.dollarNames = rules.dollarNames;
    this.identifierEscapes = rules.identifierEscapes;
    this.unicodeQuotes = rules.unicodeQuotes;
    this.asciiWords = rules.asciiWords;
    this.hashComments = rules.hashComments;
    this.hashCommentNeedsSpace = rules.hashCommentNeedsSpace;
    this.slashComments = rules.slashComments;
    this.verticalDelimiter = rules.splitOnVerticalDelimiter;
    this.dashCommentNeedsSpace = rules.dashCommentNeedsSpace;
    this.nestedComments = rules.nestedComments;
    this.userVariables = rules.userVariables;
    this.hashIdentifiers = rules.hashIdentifiers;
    this.nationalStrings = rules.nationalStrings;
    this.moneyLiterals = rules.moneyLiterals;
    this.number = rules.numbersEndAtDigits ? TSQL_NUMBER : NUMBER;
    this.semicolonEnds = rules.semicolonEnds;
    this.unicodeIdentifiers = rules.unicodeIdentifiers;
    const extraSpaces = new Set([...rules.extraSpaces].map((char) => char.charCodeAt(0)));
    this.extraSpaces = extraSpaces;
    this.blank =
      extraSpaces.size === 0 ? isSpace : (code) => (code < 0x80 ? isSpace(code) : extraSpaces.has(code));
    this.codeComments = rules.executableComments && executableComments;
    this.mariadbComments = rules.mariadbExecutableComments;
    for (const char of rules.namedParameterPrefixes) this.parameterStarts[char.charCodeAt(0)] = 1;
    const stops =
      `'"-/` +
      (rules.semicolonEnds ? ';' : '') +
      // A GO line is checked at each line start.
      (rules.batchSeparator ? '\n' : '') +
      (rules.dollarQuotes || rules.heredocs ? '$' : '') +
      (rules.splitOnVerticalDelimiter ? '\\' : '') +
      (rules.parenthesesHoldDelimiter ? '()' : '') +
      (rules.backtickIdentifiers ? '`' : '') +
      (rules.hashComments ? '#' : '') +
      (rules.executableComments ? '*' : '') +
      (rules.bracketIdentifiers ? '[' : '');
    for (const char of stops) this.stops[char.charCodeAt(0)] = 1;
  }

  /**
   * The splitter's fast path inside a statement whose words no longer matter: skips characters that can't start a
   * token the splitter cares about (a quote, comment, delimiter, parenthesis or dollar quote) and returns where it
   * stopped, at most the window's end. It keeps the lexer's rules: `$` inside a word doesn't start a dollar quote, and
   * a one-letter word right before `'` starts a prefixed string (`E''`, `b''`). Sets `plainLast`.
   */
  skipPlain(at: number): number {
    const text = this.text;
    const base = this.base;
    const limit = this.limit;
    const stops = this.stops;
    const delimiter = this.delimiter === ';' ? -1 : this.delimiter.charCodeAt(0);
    // The run of word or number characters the scan is in: where it started, and whether it started with a digit.
    let run = this.plainRunEnd === at ? this.plainRunStart : -1;
    let digitRun = run !== -1 && this.plainRunDigit;
    let last = -1;
    let i = at;
    while (i < limit) {
      const code = text.charCodeAt(i - base);
      if (code === delimiter) break;
      if (code < 128) {
        if (stops[code] === 1) {
          if (code === 36 && run !== -1) {
            // `a$$b` is one identifier; after digits (`1e5$$`, `12abc$$`) the lexer decides, from the run's start.
            if (digitRun) {
              i = run;
              break;
            }
            last = ++i;
            continue;
          }
          if (code === 42 && !this.executable) {
            run = -1;
            last = ++i;
            continue;
          }
          // A one-letter word right before `'` may start a prefixed string (`E''`, `b''`): the lexer reads it from the
          // letter.
          if (
            code === 39 &&
            run === i - 1 &&
            !digitRun &&
            this.prefixEscapes(text.charCodeAt(i - 1 - base)) !== null
          ) {
            i--;
          }
          break;
        }
        const lower = code | 32;
        if ((lower >= 97 && lower <= 122) || code === 95 || isDigit(code)) {
          if (run === -1) {
            run = i;
            digitRun = isDigit(code);
          }
        } else {
          run = -1;
        }
        if (code > 32) last = i + 1;
        i++;
      } else if (this.unicodeIdentifiers && this.extraSpaces.has(code)) {
        run = -1;
        i++;
      } else if (this.unicodeIdentifiers) {
        // Postgres reads every non-ASCII character as an identifier character.
        if (run === -1) {
          run = i;
          digitRun = false;
        }
        last = ++i;
      } else {
        // A Unicode quote starts a string or a name, which the lexer reads.
        if (this.unicodeQuotes && (code === 0x2018 || code === 0x201c)) break;
        const point = text.codePointAt(i - base) ?? code;
        const width = point > 0xffff ? 2 : 1;
        if (this.blank(code)) {
          run = -1;
        } else {
          // ClickHouse's names are ASCII: the character ends the run, so a `$` after it may start a heredoc.
          if (this.asciiWords) run = -1;
          else if (run === -1) {
            run = i;
            digitRun = false;
          }
          last = i + width;
        }
        i += width;
      }
    }
    this.plainRunEnd = run !== -1 ? i : -1;
    this.plainRunStart = run;
    this.plainRunDigit = digitRun;
    this.plainLast = last;
    return i;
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

  /** The char code at absolute `at`, which must be inside the window. */
  code0(at: number): number {
    return this.text.charCodeAt(at - this.base);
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
    this.isDelimiter = false;
    this.isCopyData = false;
    this.unclosed = false;
    const partial = this.partial;
    if (partial) {
      this.start = partial.start;
      this.resume(partial);
      return;
    }
    if (this.copyData) {
      this.start = at;
      return this.long(Long.CopyLine, at, at, 'other', 0, '', false);
    }
    // The splitter has no use for whitespace tokens: skip ASCII whitespace and read the token after it.
    if (this.splitting && !this.copyPending) {
      const text = this.text;
      const base = this.base;
      const from = at;
      let code = text.charCodeAt(at - base);
      while (at < this.limit && (code === 32 || code === 10 || code === 9 || code === 13)) {
        if (code === 10) this.lineStart = true;
        at++;
        code = text.charCodeAt(at - base);
      }
      if (at >= this.limit) {
        this.start = from;
        return this.token('whitespace', at);
      }
    }
    this.start = at;
    const char = this.code(at);

    if (
      this.splitting &&
      this.delimiter !== ';' &&
      char === this.delimiter.charCodeAt(0) &&
      this.delimiterAt(at)
    ) {
      this.isDelimiter = true;
      return this.token('punctuation', at + this.delimiter.length);
    }

    switch (char) {
      case 32:
      case 9:
      case 10:
      case 13:
        return this.whitespace(at);
      case 59: // ;
        this.isDelimiter = this.splitting && this.semicolonEnds && this.delimiter === ';';
        return this.token('punctuation', at + 1);
      case 44: // ,
      case 40: // (
      case 41: // )
      case 46: // .
      case 93: // ]
      case 123: // {
      case 125: // }
        if (char === 46 && isDigit(this.code(at + 1))) break; // .5
        return this.token('punctuation', at + 1);
      case 39: // '
        return this.long(Long.Quoted, at, at + 1, 'string', 0, "'", this.backslashEscapes);
      case 34: // "
        return this.long(
          Long.Quoted,
          at,
          at + 1,
          this.doubleQuotedStrings ? 'string' : 'quotedIdentifier',
          0,
          '"',
          this.doubleQuotedStrings ? this.backslashEscapes : this.identifierEscapes,
        );
      case 96: // `
        if (!this.backtickIdentifiers) break;
        return this.long(Long.Quoted, at, at + 1, 'quotedIdentifier', 0, '`', this.identifierEscapes);
      case 91: // [
        if (!this.bracketIdentifiers) return this.token('punctuation', at + 1);
        // SQL Server and SQLite double a ] inside a [...] name, as the other quotes are doubled.
        return this.long(Long.Quoted, at, at + 1, 'quotedIdentifier', 0, ']', false);
      case 45: // -
        // `--` comments; MySQL needs whitespace or a control character after them.
        if (this.code(at + 1) === 45 && (!this.dashCommentNeedsSpace || this.code(at + 2) <= 32)) {
          return this.long(Long.Line, at, at + 2, 'comment', 0, '', false);
        }
        break;
      case 35: /* # */ {
        // ClickHouse's `#` needs a space or `!` after it (`# note`, `#!shebang`); `#x` is an error.
        const next = this.hashCommentNeedsSpace ? this.code(at + 1) : 32;
        if (this.hashComments && (next === 32 || next === 33))
          return this.long(Long.Line, at, at + 1, 'comment', 0, '', false);
        if (this.hashComments) return this.token('other', at + 1);
        if (this.hashIdentifiers) {
          const length = this.match(HASH_NAME, at);
          if (length) return this.token('identifier', at + length);
        }
        break;
      }
      case 47: // /
        if (this.code(at + 1) === 42) return this.blockComment(at);
        if (this.slashComments && this.code(at + 1) === 47)
          return this.long(Long.Line, at, at + 2, 'comment', 0, '', false);
        break;
      case 92: // \
        // ClickHouse's `\G` ends a statement, as `;` does.
        if (this.verticalDelimiter && this.code(at + 1) === 71) {
          this.isDelimiter = this.splitting && this.delimiter === ';';
          return this.token('punctuation', at + 2);
        }
        break;
      case 42: // *
        if (this.executable && this.code(at + 1) === 47) {
          this.executable = false;
          return this.token('other', at + 2);
        }
        break;
      case 66: // B
      case 69: // E
      case 88: // X
      case 98: // b
      case 101: // e
      case 120: /* x */ {
        const escapes = this.prefixEscapes(char);
        if (escapes !== null && this.code(at + 1) === 39)
          return this.long(Long.Quoted, at, at + 2, 'string', 0, "'", escapes);
        break;
      }
      case 78: // N
      case 110: // n
        if (this.nationalStrings && this.code(at + 1) === 39)
          return this.long(Long.Quoted, at, at + 2, 'string', 0, "'", false);
        break;
      case 36: // $
        if (this.heredocs) return this.heredoc(at);
        if (this.dollarNames) return this.dollarName(at);
        if (this.dollarQuotes) return this.dollar(at);
        if (this.moneyLiterals) return this.money(at);
        break;
      case 64: // @
        if (this.userVariables) {
          const length = this.match(MYSQL_VARIABLE, at);
          if (length) return this.token('identifier', at + length);
        }
        break;
    }

    if (this.unicodeQuotes && (char === 0x2018 || char === 0x201c)) {
      const string = char === 0x2018;
      return this.long(
        Long.Dollar,
        at,
        at + 1,
        string ? 'string' : 'quotedIdentifier',
        0,
        string ? '’' : '”',
        false,
      );
    }
    if (char === 63 || (char < 128 && this.parameterStarts[char] === 1)) {
      const length = this.match(NAMED_PARAMETER, at);
      if (length) return this.token('parameter', at + length);
    }
    // ASCII fast paths for numbers and words; the regexes handle the rest.
    if (isDigit(char)) {
      const end = this.run(at + 1, isDigit);
      const next = this.code(end);
      // `1.5`, `1e3` and `0x1F` (also `0b`, `0o`) go to the regex.
      const prefixed = end === at + 1 && char === 48 && /[xXbBoO]/.test(String.fromCharCode(next));
      if (next !== 46 && next !== 69 && next !== 101 && !prefixed) return this.numberAt(at, end);
    } else if (isWordStart(char)) {
      const end = this.run(at + 1, isWordPart);
      const after = this.code(end);
      if (this.asciiWords || after < 0x80 || this.extraSpaces.has(after)) return this.word(at, end - at);
    } else if (char > 0x7f && this.asciiWords) {
      if (this.blank(char)) return this.whitespace(at);
      return this.token('other', at + (char >= 0xd800 && char <= 0xdbff && at + 1 < this.limit ? 2 : 1));
    } else if (char > 0x7f && (this.extraSpaces.has(char) || (isSpace(char) && !this.unicodeIdentifiers))) {
      return this.whitespace(at);
    }
    const number = this.match(this.number, at);
    if (number) {
      // `1e`, `1e+`, `0x` at the window's edge may continue (`1e+5`, `0x1F`): wait for more before deciding.
      if (!this.final && at + number + 3 > this.limit) throw MORE;
      return isDigit(char) ? this.numberAt(at, at + number) : this.token('number', at + number);
    }
    const word = this.match(this.unicodeIdentifiers ? PG_WORD : WORD, at);
    if (word) return this.word(at, this.beforeSpace(at, word));
    const operator = this.match(OPERATOR, at);
    if (operator) return this.token('operator', at + operator);
    if (isSpace(char)) return this.whitespace(at);
    this.token('other', at + (char >= 0xd800 && char <= 0xdbff && at + 1 < this.limit ? 2 : 1));
  }

  /**
   * A number that starts with a digit and ends at `end`. With `dollarNames`, ASCII word characters right after it make
   * it a name, as ClickHouse reads `1a` (and `0x` with no hex digits): one that stops at a `$`, so `1a$$…$$` is `1a`
   * and a heredoc.
   */
  private numberAt(at: number, end: number): void {
    if (!this.dollarNames || !isAsciiWordChar(this.code(end))) return this.token('number', end);
    let name = end + 1;
    while (isAsciiWordChar(this.code(name))) name++;
    this.token('identifier', name);
  }

  /**
   * Whether the string a one-letter prefix starts right before `'` takes backslash escapes (`E''`, CockroachDB's
   * `b''`) or not (Redshift's bit and hex strings); null when the letter starts no string, and is a word.
   */
  private prefixEscapes(letter: number): boolean | null {
    const lower = letter | 32;
    if (lower === 101 && this.escapeStrings) return true;
    // CockroachDB's `b'…'` bytes take backslash escapes. Postgres reads `b'x\'` as a bit string that ends at the second
    // quote, but `bit_in` refuses its `x` and `\`, which aborts the whole batch before any statement after it runs.
    if (letter === 98 && this.bytesLiterals) return true;
    if ((lower === 98 || lower === 120) && this.bitStrings) return false;
    return null;
  }

  /** A word's length up to the first of `extraSpaces` in it (PG_WORD takes every non-ASCII character). */
  private beforeSpace(at: number, length: number): number {
    if (this.extraSpaces.size === 0) return length;
    for (let i = 0; i < length; i++) if (this.extraSpaces.has(this.code(at + i))) return i;
    return length;
  }

  /** The end of a run of characters that pass `test`, from `at`. */
  private run(at: number, test: (code: number) => boolean): number {
    const text = this.text;
    const base = this.base;
    let end = at;
    while (end < this.limit && test(text.charCodeAt(end - base))) end++;
    return end;
  }

  private delimiterAt(at: number): boolean {
    for (let i = 1; i < this.delimiter.length; i++) {
      if (this.code(at + i) !== this.delimiter.charCodeAt(i)) return false;
    }
    return true;
  }

  /** Whitespace. Right after `COPY … FROM STDIN` it stops after the first newline, where the data starts. */
  private whitespace(at: number): void {
    const text = this.text;
    const base = this.base;
    let end = at + 1;
    if (this.copyPending) {
      while (
        text.charCodeAt(end - 1 - base) !== 10 &&
        end < this.limit &&
        this.blank(text.charCodeAt(end - base))
      )
        end++;
      if (text.charCodeAt(end - 1 - base) === 10) {
        this.copyPending = false;
        this.copyData = true;
      }
    } else {
      end = this.run(end, this.blank);
    }
    if (this.splitting && text.slice(at - base, end - base).includes('\n')) this.lineStart = true;
    this.token('whitespace', end);
  }

  /** A block comment, or the opening of a MySQL/MariaDB executable comment (`/*!50003`, MariaDB's `/*M!100100`). */
  private blockComment(at: number): void {
    if (this.codeComments && !this.executable) {
      const third = this.code(at + 2);
      const versioned =
        third === 33 ? 3 : this.mariadbComments && third === 77 && this.code(at + 3) === 33 ? 4 : 0;
      if (versioned) {
        let end = at + versioned;
        while (isDigit(this.code(end))) end++;
        this.executable = true;
        return this.token('other', end);
      }
    }
    this.long(Long.Block, at, at + 2, 'comment', 1, '', false);
  }

  /** Postgres `$`: a positional parameter (`$1`), a dollar quote (`$$`, `$tag$`), or a lone `$`. */
  private dollar(at: number): void {
    if (isDigit(this.code(at + 1))) {
      let end = at + 2;
      while (isDigit(this.code(end))) end++;
      return this.token('parameter', end);
    }
    let end = at + 1;
    while (isTagChar(this.code(end))) end++;
    if (this.code(end) !== 36) return this.token('other', at + 1);
    this.long(Long.Dollar, at, end + 1, 'string', 0, this.slice(at, end + 1), false);
  }

  /**
   * ClickHouse's `$`: a heredoc (`$$`, `$tag$`, the tag ASCII word characters), when the rest of the text closes it;
   * otherwise a name or a lone `$` (`dollarName`), decided in `resume` once the input is final. A `$…$` with any other
   * tag that comes again later is a heredoc on servers before 25.8, so it is an `other` token (`Long.OldHeredoc`).
   */
  private heredoc(at: number): void {
    let end = at + 1;
    while (isAsciiWordChar(this.code(end))) end++;
    const next = this.code(end);
    if (next === 36) return this.long(Long.Heredoc, at, end + 1, 'string', 0, this.slice(at, end + 1), false);
    if (next === -1) return this.dollarName(at);
    // Before 25.8 the tag runs to the next `$` (`$-$`, `$a'$`): resume decides once it knows whether that comes again.
    this.long(Long.OldHeredoc, at, end, 'other', 0, '', false);
  }

  /** A name that starts with `$` (`$x`, `$1`, `$t$x`), or a lone `$` before anything else. */
  private dollarName(at: number): void {
    if (!isAsciiWordChar(this.code(at + 1))) return this.token('other', at + 1);
    let end = at + 2;
    while (isWordPart(this.code(end))) end++;
    this.token('identifier', end);
  }

  /**
   * T-SQL's `$`: a money literal (`$1.50`), a pseudo-column (`$action`, `$identity`), or a bare `$`, which is a money
   * literal too (0.00): a word right after it is a token of its own (`$UPDATE` is `$ UPDATE`).
   */
  private money(at: number): void {
    const next = this.code(at + 1);
    const number = isDigit(next) || next === 46 ? this.match(this.number, at + 1) : 0;
    if (number) {
      // As for a bare number: `$1e` at the window's edge may continue.
      if (!this.final && at + 1 + number + 3 > this.limit) throw MORE;
      return this.token('number', at + 1 + number);
    }
    const word = this.match(WORD, at + 1);
    if (word && PSEUDO_COLUMNS.has(asciiUpper(this.slice(at + 1, at + 1 + word))))
      return this.token('identifier', at + 1 + word);
    this.token('number', at + 1);
  }

  /** A word token. The splitter tells keywords apart itself, so only `tokenize` looks them up. */
  private word(at: number, length: number): void {
    // The mysql client ends a statement at its delimiter even inside a word (`END$$`).
    if (this.splitting && this.delimiter !== ';') {
      const cut = this.slice(at, at + length).indexOf(this.delimiter);
      if (cut > 0) length = cut;
    }
    const keyword = !this.splitting && length <= 12 && KEYWORDS.has(asciiUpper(this.slice(at, at + length)));
    this.token(keyword ? 'keyword' : 'identifier', at + length);
  }

  /** Starts a long token. One object is reused for every long token: at most one is pending at a time. */
  private long(
    kind: Long,
    start: number,
    pos: number,
    type: Token['type'],
    depth: number,
    close: string,
    escapes: boolean,
  ): void {
    const partial = this.pending;
    partial.kind = kind;
    partial.start = start;
    partial.pos = pos;
    partial.type = type;
    partial.depth = depth;
    partial.close = close;
    partial.escapes = escapes;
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
    // The final input ends inside the token.
    const unclosed = (): void => {
      this.unclosed = true;
      finish(limit);
    };
    switch (partial.kind) {
      case Long.Line: {
        const newline = text.indexOf('\n', i);
        if (newline !== -1 && newline < limit) return finish(newline);
        return this.final ? finish(limit) : pause(limit);
      }
      case Long.Dollar:
      case Long.Heredoc: {
        const close = text.indexOf(partial.close, i);
        if (close !== -1 && close + partial.close.length <= limit)
          return finish(close + partial.close.length);
        if (!this.final) return pause(Math.max(i, limit - partial.close.length + 1));
        if (partial.kind === Long.Dollar) return unclosed();
        // Never closed, so no heredoc: its `$` is read again as a name or a lone `$`.
        this.partial = null;
        return this.dollarName(partial.start);
      }
      case Long.OldHeredoc: {
        if (partial.close === '') {
          const dollar = text.indexOf('$', i);
          if (dollar === -1 || dollar >= limit) {
            if (!this.final) return pause(limit);
            this.partial = null;
            return this.dollarName(partial.start);
          }
          partial.close = text.slice(partial.start - base, dollar + 1);
          i = dollar + 1;
        }
        const again = text.indexOf(partial.close, i);
        // An older server reads a heredoc to the opener's next copy, which this reading can't hide anything from: the
        // opener alone is an `other` token, so the statement is `unknown` (review of #497).
        if (again !== -1 && again + partial.close.length <= limit) {
          this.partial = null;
          return this.token('other', partial.start + partial.close.length);
        }
        if (!this.final) return pause(Math.max(i, limit - partial.close.length + 1));
        this.partial = null;
        return this.dollarName(partial.start);
      }
      case Long.Block: {
        let depth = partial.depth;
        while (i < limit) {
          const char = text.charCodeAt(i);
          if (char === 42 || (char === 47 && this.nestedComments)) {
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
        return this.final ? unclosed() : pause(limit);
      }
      case Long.Quoted: {
        const quote = partial.close;
        const code = quote.charCodeAt(0);
        const escapes = partial.escapes;
        while (i < limit) {
          // Without backslash escapes, jump straight to the next quote.
          if (!escapes) {
            const next = text.indexOf(quote, i);
            if (next === -1 || next >= limit) break;
            i = next;
          }
          const char = text.charCodeAt(i);
          if (char === 92 && escapes) {
            if (i + 1 >= limit && !this.final) return pause(i);
            i += 2;
            continue;
          }
          if (char === code) {
            if (i + 1 >= limit && !this.final) return pause(i);
            if (i + 1 < limit && text.charCodeAt(i + 1) === code) {
              i += 2;
              continue;
            }
            return finish(i + 1);
          }
          i++;
        }
        return this.final ? unclosed() : pause(limit);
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
