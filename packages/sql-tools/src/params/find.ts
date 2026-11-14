import { PARAMETER_STYLES, QUERY_PARAM_KEY_PATTERN } from '@suite/contracts';

import { rulesFor } from '../dialects';
import { tokenize } from '../tokenize';
import type { FoundParameter, ParameterStyle, SqlDialect, Token } from '../types';

// findParameters (WP 5.13, plan §2.2): the query parameters of a text, read off `tokenize` in one pass, so strings,
// comments and quoted names never hold one. The lexer reads `?`, `?3`, Postgres's `$3` and, where the dialect has
// them, `:name`, `@name` and `$name`; this file adds `:name` where the lexer doesn't read it, `$3` elsewhere, and
// `${name}`, and leaves out what only looks like a parameter: slices, labels, the jsonb `?` operators, and
// ClickHouse's ternary `a ? b : c` and `{name:Type}` substitutions (WP 5.5 PR 2).

/** A token that ends an operand: after one, `:` is a slice or a label, and `?` can be an operator. */
function endsOperand(token: Token): boolean {
  switch (token.type) {
    case 'identifier':
    case 'quotedIdentifier':
    case 'number':
    case 'string':
    case 'parameter':
      return true;
    case 'punctuation':
      return token.text === ')' || token.text === ']';
    default:
      return false;
  }
}

/** A token that starts the right operand of a `?` operator. `ROW` and `ROWS` follow a placeholder (FETCH FIRST ? ROWS). */
function startsOperand(token: Token): boolean {
  switch (token.type) {
    case 'quotedIdentifier':
    case 'number':
    case 'string':
    case 'parameter':
      return true;
    case 'identifier':
      return !/^rows?$/i.test(token.text);
    case 'punctuation':
      return token.text === '(';
    default:
      return false;
  }
}

const isWord = (token: Token | undefined): token is Token =>
  token?.type === 'identifier' || token?.type === 'keyword';

/** The token at `index` when it starts exactly where `after` ends. */
function touching(tokens: readonly Token[], index: number, after: Token): Token | undefined {
  const token = tokens[index];
  return token?.start === after.end ? token : undefined;
}

const isSignificant = (token: Token | undefined): token is Token =>
  token !== undefined && token.type !== 'whitespace' && token.type !== 'comment';

function nextSignificant(tokens: readonly Token[], index: number): Token | null {
  for (let i = index + 1; i < tokens.length; i++) {
    const token = tokens[i];
    if (isSignificant(token)) return token;
  }
  return null;
}

/** The index of the significant token before `index`, or -1. */
function previousSignificant(tokens: readonly Token[], index: number): number {
  for (let i = index - 1; i >= 0; i--) if (isSignificant(tokens[i])) return i;
  return -1;
}

const isPunctuation = (token: Token | undefined, text: string): boolean =>
  token?.type === 'punctuation' && token.text === text;

/**
 * Where a substitution's type ends, when the `:` at `colon` follows `{` and a name: the index of the `}` that closes
 * the `{`, with the type's parentheses counted (`{x:Enum8('}' = 1)}`). -1 when it isn't one, or nothing closes it.
 */
function substitutionEnd(tokens: readonly Token[], colon: number): number {
  const name = previousSignificant(tokens, colon);
  if (!isWord(tokens[name]) || !isPunctuation(tokens[previousSignificant(tokens, name)], '{')) return -1;
  let depth = 0;
  for (let i = colon + 1; i < tokens.length; i++) {
    const token = tokens[i];
    if (isPunctuation(token, '(')) depth++;
    else if (isPunctuation(token, ')')) depth--;
    else if (depth <= 0 && isPunctuation(token, '}')) return i;
  }
  return -1;
}

/** A parameter read at a token: its style, key, and the index of its last token. */
interface Read {
  style: ParameterStyle;
  key: string;
  last: number;
}

/**
 * The query parameters of `sql` in the styles given (default: all four), in text order, with offsets in `sql`.
 * Keys follow the contract: `:name`, `@name`, `$name` and `${name}` → `name`; `$3` and `?3` → `3`; each bare `?` its
 * 1-based position among the bare `?` found. A parameter whose key doesn't fit `QUERY_PARAM_KEY_PATTERN` isn't one.
 */
export function findParameters(
  sql: string,
  dialect: SqlDialect,
  styles: readonly ParameterStyle[] = PARAMETER_STYLES,
): FoundParameter[] {
  const enabled = new Set(styles);
  const { questionMarkOperator, ternaryColon, substitutions } = rulesFor(dialect);
  const tokens = tokenize(sql, dialect);
  const found: FoundParameter[] = [];
  let ordinal = 0;
  /** Depth inside `[…]`, where `:` is an array slice. */
  let brackets = 0;
  /** Depth inside `(…)`, and the depths of ternary `?` operators whose `:` hasn't come yet (`ternaryColon`). */
  let parentheses = 0;
  const ternaries: number[] = [];
  let previous: Token | null = null;

  /** `?` as the jsonb operator: between two operands, or written `?|` / `?&`. */
  const isOperator = (index: number, token: Token): boolean => {
    if (!questionMarkOperator || previous === null || !endsOperand(previous)) return false;
    const after = touching(tokens, index + 1, token);
    if (after?.type === 'operator' && (after.text === '|' || after.text === '&')) return true;
    const next = nextSignificant(tokens, index);
    return next !== null && startsOperand(next);
  };

  const read = (index: number, token: Token): Read | null => {
    if (token.type === 'parameter') {
      if (token.text === '?') {
        const operator = isOperator(index, token);
        if (operator && ternaryColon) ternaries.push(parentheses);
        if (!enabled.has('questionMark') || operator) return null;
        ordinal++;
        return { style: 'questionMark', key: String(ordinal), last: index };
      }
      if (token.text.startsWith('?')) return { style: 'questionMark', key: token.text.slice(1), last: index };
      if (/^\$\d/.test(token.text)) return { style: 'dollarNumber', key: token.text.slice(1), last: index };
      return { style: 'colonName', key: token.text.slice(1), last: index };
    }
    if (token.type !== 'other') return null;
    if (token.text === ':') {
      // `:name` where the lexer doesn't read it: not after an operand with nothing between (a label, `a[1:n]`), and
      // not inside brackets (`a[lo:hi]`, `a[:n]`).
      const word = touching(tokens, index + 1, token);
      const glued = previous !== null && previous.end === token.start && endsOperand(previous);
      if (!isWord(word) || glued || brackets > 0) return null;
      return { style: 'colonName', key: word.text, last: index + 1 };
    }
    if (token.text === '$') {
      const next = touching(tokens, index + 1, token);
      if (next?.type === 'number' && /^\d+$/.test(next.text))
        return { style: 'dollarNumber', key: next.text, last: index + 1 };
      if (next?.type !== 'punctuation' || next.text !== '{') return null;
      const word = touching(tokens, index + 2, next);
      const close = isWord(word) ? touching(tokens, index + 3, word) : undefined;
      if (!isWord(word) || close?.type !== 'punctuation' || close.text !== '}') return null;
      return { style: 'dollarBrace', key: word.text, last: index + 3 };
    }
    return null;
  };

  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (token === undefined || token.type === 'whitespace' || token.type === 'comment') continue;
    if (token.type === 'punctuation' && token.text === '[') brackets++;
    if (token.type === 'punctuation' && token.text === ']') brackets = Math.max(0, brackets - 1);
    if (isPunctuation(token, '(')) parentheses++;
    if (isPunctuation(token, ')')) {
      parentheses--;
      while ((ternaries.at(-1) ?? -1) > parentheses) ternaries.pop();
    }
    if (token.type === 'other' && token.text === ':') {
      // A substitution's type holds no parameter; nor does the `:` that closes a ternary.
      const end = substitutions ? substitutionEnd(tokens, index) : -1;
      const closesTernary = ternaries.at(-1) === parentheses;
      if (end !== -1 || closesTernary) {
        if (end === -1) ternaries.pop();
        index = Math.max(index, end);
        previous = tokens[index] ?? token;
        continue;
      }
    }
    const parameter = read(index, token);
    if (parameter && enabled.has(parameter.style) && QUERY_PARAM_KEY_PATTERN.test(parameter.key)) {
      const end = tokens[parameter.last]?.end ?? token.end;
      found.push({
        key: parameter.key,
        style: parameter.style,
        start: token.start,
        end,
        text: sql.slice(token.start, end),
      });
      index = parameter.last;
      previous = tokens[index] ?? token;
      continue;
    }
    previous = token;
  }
  return found;
}
