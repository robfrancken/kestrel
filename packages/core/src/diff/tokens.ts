import { tokenize, type SqlDialect, type Token } from '@suite/sql-tools';

// Token-level reading of definitions (WP 5.12 §2.3): comparison, the dependency scan and qualifier stripping all go
// through the dialect's tokenizer, so a word inside a string or a comment is never taken for a name.

const NAME_TYPES = new Set<Token['type']>(['identifier', 'quotedIdentifier', 'keyword']);

/** The name a token spells: a quoted identifier without its quotes, anything else as written. */
export function nameOf(token: Token): string {
  if (token.type !== 'quotedIdentifier') return token.text;
  const quote = token.text[0] ?? '"';
  const close = quote === '[' ? ']' : quote;
  return token.text.slice(1, -1).replaceAll(close + close, close);
}

/** Whether `token` names `name`: exactly when quoted, and case-insensitively when not. */
export function names(token: Token, name: string): boolean {
  if (token.type === 'quotedIdentifier') return nameOf(token) === name;
  return NAME_TYPES.has(token.type) && token.text.toLowerCase() === name.toLowerCase();
}

/** The next token after `index` that isn't whitespace or a comment. */
function nextSignificant(tokens: Token[], index: number): Token | undefined {
  for (let i = index + 1; i < tokens.length; i++) {
    const token = tokens[i];
    if (token && token.type !== 'whitespace' && token.type !== 'comment') return token;
  }
  return undefined;
}

/** Whether the token at `index` qualifies the next name: `<qualifier>.` */
export const qualifies = (tokens: Token[], index: number): boolean =>
  nextSignificant(tokens, index)?.text === '.';

const trimStatement = (sql: string): string => sql.trim().replace(/;\s*$/, '').trimEnd();

/**
 * Whether two definitions are the same: keywords in any case, a trailing semicolon ignored, and with
 * `ignoreWhitespace` whitespace and comments ignored too. Strings, numbers and names must match exactly.
 */
export function sameDefinition(
  a: string,
  b: string,
  dialect: SqlDialect,
  ignoreWhitespace: boolean,
): boolean {
  const read = (sql: string): string[] =>
    tokenize(trimStatement(sql), dialect)
      .filter((t) => !ignoreWhitespace || (t.type !== 'whitespace' && t.type !== 'comment'))
      .map((t) => (t.type === 'keyword' ? t.text.toUpperCase() : t.text));
  const left = read(a);
  const right = read(b);
  return left.length === right.length && left.every((text, i) => text === right[i]);
}

/**
 * Every name a definition mentions, for the dependency scan: identifiers as written and in lower case, quoted
 * identifiers without their quotes. It over-approximates (keywords count too), which only adds dependencies.
 */
export function referencedNames(ddl: string, dialect: SqlDialect): Set<string> {
  const out = new Set<string>();
  for (const token of tokenize(ddl, dialect)) {
    if (!NAME_TYPES.has(token.type)) continue;
    out.add(nameOf(token));
    if (token.type !== 'quotedIdentifier') out.add(token.text.toLowerCase());
  }
  return out;
}

/** A string literal's text starts with `<qualifier>.` or `"<qualifier>".`: a regclass name, as in nextval('s.x'). */
function qualifiedString(text: string, qualifier: string): number {
  for (const prefix of [`'${qualifier}.`, `'"${qualifier}".`])
    if (text.startsWith(prefix)) return prefix.length;
  return -1;
}

/**
 * The text with a scope's own qualifier dropped, so expressions from two scopes compare equal: `staging.f(x)` and
 * `nextval('staging.x_seq'::regclass)` read as `f(x)` and `nextval('x_seq'::regclass)` for the scope `staging`.
 */
export function unqualified(text: string, qualifier: string | null, dialect: SqlDialect): string {
  if (qualifier === null) return text;
  const tokens = tokenize(text, dialect);
  let out = '';
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (!token) continue;
    if (names(token, qualifier) && qualifies(tokens, i)) {
      // Skip the qualifier and its dot.
      while (tokens[i + 1] && tokens[i + 1]?.text !== '.') i++;
      i++;
      continue;
    }
    const at = token.type === 'string' ? qualifiedString(token.text, qualifier) : -1;
    out += at < 0 ? token.text : `'${token.text.slice(at)}`;
  }
  return out;
}
