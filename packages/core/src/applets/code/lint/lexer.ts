// Query-lens design §5.6: a lexer for the parts of PHP the pre-run lint must get right (comments, `#[` attributes,
// quoted strings, heredoc, nowdoc and backticks), so nothing inside them looks like code. One pass with charCodeAt;
// it never throws.

export interface PhpToken {
  kind:
    | 'inlineHtml'
    | 'openTag'
    | 'closeTag'
    | 'comment'
    | 'attribute'
    | 'string'
    | 'backtick'
    | 'variable'
    | 'name'
    | 'number'
    | 'operator'
    | 'whitespace';
  text: string;
  /** 1-based; columns count UTF-16 code units, as CodeMirror does. The end is exclusive. */
  line: number;
  column: number;
  endLine: number;
  endColumn: number;
}

const TAB = 0x09;
const LF = 0x0a;
const CR = 0x0d;
const SPACE = 0x20;
const DOUBLE_QUOTE = 0x22;
const HASH = 0x23;
const DOLLAR = 0x24;
const SINGLE_QUOTE = 0x27;
const STAR = 0x2a;
const PLUS = 0x2b;
const MINUS = 0x2d;
const DOT = 0x2e;
const SLASH = 0x2f;
const ZERO = 0x30;
const COLON = 0x3a;
const LESS = 0x3c;
const EQUALS = 0x3d;
const GREATER = 0x3e;
const QUESTION = 0x3f;
const OPEN_BRACKET = 0x5b;
const BACKSLASH = 0x5c;
const UNDERSCORE = 0x5f;
const BACKTICK = 0x60;
const OPEN_BRACE = 0x7b;
const CLOSE_BRACE = 0x7d;

const isWhitespace = (c: number): boolean => c === SPACE || (c >= TAB && c <= CR);
const isDigit = (c: number): boolean => c >= ZERO && c <= 0x39;
const isHexDigit = (c: number): boolean => isDigit(c) || ((c | 0x20) >= 0x61 && (c | 0x20) <= 0x66);
/** PHP's label characters: ASCII letters, `_` and every byte from 0x80 (here, every non-ASCII code unit). */
const isNameStart = (c: number): boolean =>
  ((c | 0x20) >= 0x61 && (c | 0x20) <= 0x7a) || c === UNDERSCORE || c >= 0x80;
const isNameChar = (c: number): boolean => isNameStart(c) || isDigit(c);

/** Whether `<?php` (any case) starts at `at` and is followed by whitespace or the end, as PHP requires. */
function isPhpOpenTag(code: string, at: number): boolean {
  return (
    code.charCodeAt(at) === LESS &&
    code.charCodeAt(at + 1) === QUESTION &&
    (code.charCodeAt(at + 2) | 0x20) === 0x70 &&
    (code.charCodeAt(at + 3) | 0x20) === 0x68 &&
    (code.charCodeAt(at + 4) | 0x20) === 0x70 &&
    (at + 5 === code.length || isWhitespace(code.charCodeAt(at + 5)))
  );
}

function singleQuotedEnd(code: string, start: number): number {
  for (let i = start + 1; i < code.length; i++) {
    const c = code.charCodeAt(i);
    if (c === BACKSLASH) i++;
    else if (c === SINGLE_QUOTE) return i + 1;
  }
  return code.length;
}

/**
 * The end of the double-quoted or backtick string whose quote is at `start`. Its `{$…}` and `${…}` interpolations
 * hold code, which may hold strings of its own, so open strings and brace depths go on a stack (no recursion).
 */
function interpolatedEnd(code: string, start: number): number {
  // A positive entry is an open string's quote; a negative one an open interpolation's brace depth, negated.
  const stack = [code.charCodeAt(start)];
  let i = start + 1;
  while (i < code.length) {
    const c = code.charCodeAt(i);
    const top = stack.length - 1;
    const open = stack[top] as number;
    if (open > 0) {
      if (c === BACKSLASH) i += 2;
      else if (c === open) {
        stack.pop();
        i++;
        if (stack.length === 0) return i;
      } else if (
        (c === OPEN_BRACE && code.charCodeAt(i + 1) === DOLLAR) ||
        (c === DOLLAR && code.charCodeAt(i + 1) === OPEN_BRACE)
      ) {
        stack.push(-1);
        i += 2;
      } else i++;
    } else if (c === OPEN_BRACE) {
      stack[top] = open - 1;
      i++;
    } else if (c === CLOSE_BRACE) {
      if (open === -1) stack.pop();
      else stack[top] = open + 1;
      i++;
    } else if (c === SINGLE_QUOTE) i = singleQuotedEnd(code, i);
    else if (c === DOUBLE_QUOTE || c === BACKTICK) {
      stack.push(c);
      i++;
    } else i++;
  }
  return code.length;
}

/** The index after the line break at `at` (`\r\n` counts as one). */
const afterLineBreak = (code: string, at: number): number =>
  code.charCodeAt(at) === CR && code.charCodeAt(at + 1) === LF ? at + 2 : at + 1;

/**
 * The end of the heredoc or nowdoc that starts at `start`, or -1 when none does. Its closing identifier starts a
 * line, may be indented (PHP 7.3+) and is followed by a character that can't continue the identifier.
 */
function heredocEnd(code: string, start: number): number {
  if (!code.startsWith('<<<', start)) return -1;
  let i = start + 3;
  while (code.charCodeAt(i) === SPACE || code.charCodeAt(i) === TAB) i++;
  const quote = code.charCodeAt(i);
  if (quote === SINGLE_QUOTE || quote === DOUBLE_QUOTE) i++;
  const labelStart = i;
  if (!isNameStart(code.charCodeAt(i))) return -1;
  while (isNameChar(code.charCodeAt(i))) i++;
  const label = code.slice(labelStart, i);
  if (quote === SINGLE_QUOTE || quote === DOUBLE_QUOTE) {
    if (code.charCodeAt(i) !== quote) return -1;
    i++;
  }
  if (code.charCodeAt(i) !== LF && code.charCodeAt(i) !== CR) return -1;
  i = afterLineBreak(code, i);
  while (i < code.length) {
    while (code.charCodeAt(i) === SPACE || code.charCodeAt(i) === TAB) i++;
    if (code.startsWith(label, i) && !isNameChar(code.charCodeAt(i + label.length))) return i + label.length;
    while (i < code.length && code.charCodeAt(i) !== LF && code.charCodeAt(i) !== CR) i++;
    if (i < code.length) i = afterLineBreak(code, i);
  }
  return code.length;
}

/** Decimal, hexadecimal, binary and octal integers and floats, with `_` separators. */
function numberEnd(code: string, start: number): number {
  let i = start;
  const prefix = code.charCodeAt(start + 1) | 0x20;
  if (code.charCodeAt(start) === ZERO && (prefix === 0x78 || prefix === 0x62 || prefix === 0x6f)) {
    i += 2;
    while (isHexDigit(code.charCodeAt(i)) || code.charCodeAt(i) === UNDERSCORE) i++;
    return i;
  }
  while (isDigit(code.charCodeAt(i)) || code.charCodeAt(i) === UNDERSCORE) i++;
  if (code.charCodeAt(i) === DOT) {
    i++;
    while (isDigit(code.charCodeAt(i)) || code.charCodeAt(i) === UNDERSCORE) i++;
  }
  if ((code.charCodeAt(i) | 0x20) === 0x65) {
    const sign = code.charCodeAt(i + 1);
    const digit = sign === PLUS || sign === MINUS ? i + 2 : i + 1;
    if (isDigit(code.charCodeAt(digit))) {
      i = digit;
      while (isDigit(code.charCodeAt(i))) i++;
    }
  }
  return i;
}

/** A name, namespace separators included (`\App\Models\User`); `start` is its first character or a leading `\`. */
function nameEnd(code: string, start: number): number {
  let i = code.charCodeAt(start) === BACKSLASH ? start + 1 : start;
  for (;;) {
    while (isNameChar(code.charCodeAt(i))) i++;
    if (code.charCodeAt(i) !== BACKSLASH || !isNameStart(code.charCodeAt(i + 1))) return i;
    i++;
  }
}

/** A `//` or `#` comment runs to the end of its line, or to a `?>`, which closes PHP. */
function lineCommentEnd(code: string, start: number): number {
  let i = start;
  for (; i < code.length; i++) {
    const c = code.charCodeAt(i);
    if (c === LF || c === CR || (c === QUESTION && code.charCodeAt(i + 1) === GREATER)) break;
  }
  return i;
}

/** The kinds whose text can hold a line break. */
const MULTILINE = new Set<PhpToken['kind']>(['inlineHtml', 'comment', 'string', 'backtick', 'whitespace']);

/**
 * Splits PHP code into tokens whose texts join back into the code. Code with no `<?php` is lexed as PHP, the way a
 * scratchpad is run; after a `?>`, everything up to the next `<?php` or `<?=` is inline HTML. An unterminated
 * string, comment or heredoc runs to the end of the code. `significant` leaves out whitespace and comments.
 */
export function lexPhp(code: string, opts: { significant?: boolean } = {}): PhpToken[] {
  const tokens: PhpToken[] = [];
  const n = code.length;
  let line = 1;
  let lineStart = 0;

  const push = (kind: PhpToken['kind'], start: number, end: number): void => {
    const startLine = line;
    const column = start - lineStart + 1;
    if (MULTILINE.has(kind))
      for (let i = start; i < end; i++) {
        const c = code.charCodeAt(i);
        // A `\r\n` ends its line at the `\n`; the lexer never puts a token boundary between the two.
        if (c === LF || (c === CR && code.charCodeAt(i + 1) !== LF)) {
          line++;
          lineStart = i + 1;
        }
      }
    if (opts.significant && (kind === 'whitespace' || kind === 'comment')) return;
    tokens.push({
      kind,
      text: code.slice(start, end),
      line: startLine,
      column,
      endLine: line,
      endColumn: end - lineStart + 1,
    });
  };

  /** Pushes the inline HTML from `start` and the open tag that ends it; returns where PHP resumes. */
  const inlineHtml = (start: number): number => {
    let at = code.indexOf('<?', start);
    while (at !== -1 && !isPhpOpenTag(code, at) && code.charCodeAt(at + 2) !== EQUALS)
      at = code.indexOf('<?', at + 2);
    if (at === -1) {
      if (start < n) push('inlineHtml', start, n);
      return n;
    }
    if (at > start) push('inlineHtml', start, at);
    const end = at + (code.charCodeAt(at + 2) === EQUALS ? 3 : 5);
    push('openTag', at, end);
    return end;
  };

  let i = 0;
  while (isWhitespace(code.charCodeAt(i))) i++;
  if (isPhpOpenTag(code, i)) {
    if (i > 0) push('whitespace', 0, i);
    push('openTag', i, i + 5);
    i += 5;
  } else i = 0;

  while (i < n) {
    const start = i;
    const c = code.charCodeAt(i);
    const next = code.charCodeAt(i + 1);
    const heredoc = c === LESS ? heredocEnd(code, i) : -1;
    let kind: PhpToken['kind'] = 'operator';
    if (isWhitespace(c)) {
      while (isWhitespace(code.charCodeAt(i))) i++;
      kind = 'whitespace';
    } else if (c === QUESTION && next === GREATER) {
      push('closeTag', i, i + 2);
      i = inlineHtml(i + 2);
      continue;
    } else if ((c === SLASH && next === SLASH) || (c === HASH && next !== OPEN_BRACKET)) {
      i = lineCommentEnd(code, i);
      kind = 'comment';
    } else if (c === SLASH && next === STAR) {
      const close = code.indexOf('*/', i + 2);
      i = close === -1 ? n : close + 2;
      kind = 'comment';
    } else if (c === HASH) {
      i += 2;
      kind = 'attribute';
    } else if (c === SINGLE_QUOTE) {
      i = singleQuotedEnd(code, i);
      kind = 'string';
    } else if (c === DOUBLE_QUOTE || c === BACKTICK) {
      i = interpolatedEnd(code, i);
      kind = c === BACKTICK ? 'backtick' : 'string';
    } else if (heredoc !== -1) {
      i = heredoc;
      kind = 'string';
    } else if (c === DOLLAR && isNameStart(next)) {
      i++;
      while (isNameChar(code.charCodeAt(i))) i++;
      kind = 'variable';
    } else if (isNameStart(c) || (c === BACKSLASH && isNameStart(next))) {
      i = nameEnd(code, i);
      kind = 'name';
    } else if (isDigit(c) || (c === DOT && isDigit(next))) {
      i = numberEnd(code, i);
      kind = 'number';
    } else if (c === QUESTION && next === MINUS && code.charCodeAt(i + 2) === GREATER) i += 3;
    else if ((c === MINUS && next === GREATER) || (c === COLON && next === COLON)) i += 2;
    else i++;
    push(kind, start, i);
  }
  return tokens;
}
