import { Lexer } from './lexer';
import type { SqlDialect, Token } from './types';

/**
 * Tokens that cover `sql` exactly, with no gaps or overlaps, read by the same lexer as the splitter: nested block
 * comments in Postgres, MySQL's `--` rule and `#` comments, backslash escapes in MySQL strings and Postgres `E''`
 * strings, dollar quotes, MySQL executable comments (`/*!50003` and `*\/` are `other`, their content is code), and
 * ClickHouse's `//` and `# ` comments, heredocs, Unicode quotes and spaces, and `\G` (`punctuation`).
 */
export function tokenize(sql: string, dialect: SqlDialect): Token[] {
  return tokenizeWith(sql, dialect, true);
}

/** `tokenize`, optionally reading MySQL executable comments as plain comments (what an older server does). */
export function tokenizeWith(sql: string, dialect: SqlDialect, executableComments: boolean): Token[] {
  return lexWith(sql, dialect, executableComments).tokens;
}

/**
 * `tokenizeWith`, and where the last token starts when the text ends inside it (a string, quoted name or block
 * comment left open), else -1.
 */
export function lexWith(
  sql: string,
  dialect: SqlDialect,
  executableComments: boolean,
): { tokens: Token[]; unclosedAt: number } {
  const lexer = new Lexer(dialect, false, executableComments);
  lexer.feed(sql, 0, true);
  const tokens: Token[] = [];
  let at = 0;
  while (at < sql.length) {
    lexer.next(at);
    tokens.push({
      type: lexer.type,
      text: sql.slice(lexer.start, lexer.end),
      start: lexer.start,
      end: lexer.end,
    });
    at = lexer.end;
  }
  return { tokens, unclosedAt: lexer.unclosed ? lexer.start : -1 };
}

/** Tokens that carry meaning: no whitespace or comments. */
export const significant = (tokens: Token[]): Token[] =>
  tokens.filter((token) => token.type !== 'whitespace' && token.type !== 'comment');
