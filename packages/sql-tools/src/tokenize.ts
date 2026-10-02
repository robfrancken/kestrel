import type { SqlDialect, Token } from './types';

// Placeholder tokenizer (WP 0.2): enough to split on `;` outside strings, quoted identifiers and comments, and to
// find a statement's first keyword. WP 1.4 replaces it with a complete, dialect-aware one.

const KEYWORDS = new Set(
  (
    'ADD ALL ALTER ANALYZE ANALYSE AND AS ASC BEGIN BETWEEN BY CALL CASCADE CASE CHECK CLUSTER COLUMN COMMENT COMMIT ' +
    'CONSTRAINT COPY CREATE CROSS DATABASE DEFAULT DELETE DESC DESCRIBE DISTINCT DO DROP ELSE END EXCEPT EXEC EXISTS ' +
    'EXPLAIN FALSE FOR FOREIGN FROM FULL FUNCTION GRANT GROUP HAVING IF IN INDEX INNER INSERT INTERSECT INTO IS JOIN ' +
    'KEY LEFT LIKE LIMIT LOAD LOCK MERGE NOT NULL OFFSET ON OR ORDER OUTER PRAGMA PRIMARY REFERENCES REFRESH REINDEX ' +
    'RELEASE RENAME REPLACE RETURNING REVOKE RIGHT ROLLBACK SAVEPOINT SCHEMA SELECT SET SHOW START TABLE THEN TO ' +
    'TRANSACTION TRIGGER TRUE TRUNCATE UNION UNIQUE UPDATE USE USING VACUUM VALUES VIEW WHEN WHERE WITH'
  ).split(' '),
);

const isMysql = (dialect: SqlDialect): boolean => dialect === 'mysql' || dialect === 'mariadb';

// `$` is a word-continuation character (MySQL identifiers can contain it), except for the dialect that recognises
// dollar quotes (postgres): there, a bare word must not swallow a following `$$`/`$tag$` (`AS$$ …` is legal SQL).
const WORD = /[\p{L}_][\p{L}\p{N}_$]*/uy;
const WORD_NO_DOLLAR = /[\p{L}_][\p{L}\p{N}_]*/uy;
const NUMBER = /(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/y;
const WHITESPACE = /\s+/y;
const OPERATOR = /::|<>|<=|>=|!=|\|\||->>|->|[-+*/%<>=~!^&|]/y;
const DOLLAR_TAG = /\$(?:[\p{L}_][\p{L}\p{N}_]*)?\$/uy;
const POSITIONAL = /\$\d+/y;
const NAMED_PARAMETER = /[:@$][\p{L}_][\p{L}\p{N}_]*|\?\d*/uy;
const MYSQL_VARIABLE = /@@?[\p{L}_][\p{L}\p{N}_.$]*/uy;

function matchAt(pattern: RegExp, sql: string, at: number): string | null {
  pattern.lastIndex = at;
  return pattern.exec(sql)?.[0] ?? null;
}

/** The end of a quoted run starting at `at` (the opening quote). Unterminated runs end at the end of the input. */
function quotedEnd(sql: string, at: number, quote: string, backslashEscapes: boolean): number {
  let i = at + 1;
  while (i < sql.length) {
    const char = sql[i];
    if (backslashEscapes && char === '\\') {
      i += 2;
      continue;
    }
    if (char === quote) {
      if (sql[i + 1] === quote) {
        i += 2;
        continue;
      }
      return i + 1;
    }
    i++;
  }
  return sql.length;
}

export function tokenize(sql: string, dialect: SqlDialect): Token[] {
  const tokens: Token[] = [];
  const wordPattern = dialect === 'postgres' ? WORD_NO_DOLLAR : WORD;
  let i = 0;
  const push = (type: Token['type'], end: number): void => {
    tokens.push({ type, text: sql.slice(i, end), start: i, end });
    i = end;
  };
  while (i < sql.length) {
    const char = sql[i] ?? '';
    const next = sql[i + 1] ?? '';
    const whitespace = matchAt(WHITESPACE, sql, i);
    if (whitespace) {
      push('whitespace', i + whitespace.length);
    } else if ((char === '-' && next === '-') || (char === '#' && isMysql(dialect))) {
      const newline = sql.indexOf('\n', i);
      push('comment', newline === -1 ? sql.length : newline);
    } else if (char === '/' && next === '*') {
      const close = sql.indexOf('*/', i + 2);
      push('comment', close === -1 ? sql.length : close + 2);
    } else if (char === "'") {
      push('string', quotedEnd(sql, i, "'", isMysql(dialect)));
    } else if ((char === 'E' || char === 'e') && next === "'" && dialect === 'postgres') {
      push('string', quotedEnd(sql, i + 1, "'", true));
    } else if (char === '"') {
      push(isMysql(dialect) ? 'string' : 'quotedIdentifier', quotedEnd(sql, i, '"', isMysql(dialect)));
    } else if (char === '`' && dialect !== 'postgres') {
      push('quotedIdentifier', quotedEnd(sql, i, '`', false));
    } else if (char === '[' && dialect === 'sqlite') {
      const close = sql.indexOf(']', i + 1);
      push('quotedIdentifier', close === -1 ? sql.length : close + 1);
    } else if (char === '$' && dialect === 'postgres' && matchAt(POSITIONAL, sql, i)) {
      push('parameter', i + (matchAt(POSITIONAL, sql, i) ?? '').length);
    } else if (char === '$' && dialect === 'postgres' && matchAt(DOLLAR_TAG, sql, i)) {
      const tag = matchAt(DOLLAR_TAG, sql, i) ?? '$$';
      const close = sql.indexOf(tag, i + tag.length);
      push('string', close === -1 ? sql.length : close + tag.length);
    } else if (char === '@' && isMysql(dialect) && matchAt(MYSQL_VARIABLE, sql, i)) {
      push('identifier', i + (matchAt(MYSQL_VARIABLE, sql, i) ?? '').length);
    } else if (
      (char === '?' || (dialect !== 'postgres' && !isMysql(dialect) && /[:@$]/.test(char))) &&
      matchAt(NAMED_PARAMETER, sql, i)
    ) {
      push('parameter', i + (matchAt(NAMED_PARAMETER, sql, i) ?? '').length);
    } else if (matchAt(NUMBER, sql, i)) {
      push('number', i + (matchAt(NUMBER, sql, i) ?? '').length);
    } else if (matchAt(wordPattern, sql, i)) {
      const word = matchAt(wordPattern, sql, i) ?? '';
      push(KEYWORDS.has(word.toUpperCase()) ? 'keyword' : 'identifier', i + word.length);
    } else if (';,().[]{}'.includes(char)) {
      push('punctuation', i + 1);
    } else if (matchAt(OPERATOR, sql, i)) {
      push('operator', i + (matchAt(OPERATOR, sql, i) ?? '').length);
    } else {
      push('other', i + Math.max(1, String.fromCodePoint(sql.codePointAt(i) ?? 0).length));
    }
  }
  return tokens;
}

/** Tokens that carry meaning: no whitespace or comments. */
export const significant = (tokens: Token[]): Token[] =>
  tokens.filter((token) => token.type !== 'whitespace' && token.type !== 'comment');
