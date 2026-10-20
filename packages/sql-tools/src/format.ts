import { suiteError } from '@suite/contracts';
import { formatDialect } from 'sql-formatter';

import { rulesFor } from './dialects';
import { splitStatements } from './split';
import { tokenize } from './tokenize';
import type { SqlDialect, Token } from './types';

/**
 * What has to survive formatting: the same statements, each with the same tokens apart from whitespace and comments
 * (words compared case-insensitively), and every comment.
 */
function essence(sql: string, dialect: SqlDialect): { code: string[]; comments: string[] } {
  const tokens = tokenize(sql, dialect);
  const word = (token: Token): boolean => token.type === 'keyword' || token.type === 'identifier';
  const code = (text: string): string =>
    tokenize(text, dialect)
      .filter((token) => token.type !== 'whitespace' && token.type !== 'comment')
      .map((token) => (word(token) ? `w:${token.text.toUpperCase()}` : `${token.type}:${token.text}`))
      .join(' ');
  return {
    code: splitStatements(sql, dialect).map((range) => code(range.text)),
    // A multi-line block comment may be re-indented, so its whitespace is not compared.
    comments: tokens
      .filter((token) => token.type === 'comment')
      .map((token) => token.text.replace(/\s+/g, ' ').trim()),
  };
}

/**
 * Formats SQL with `sql-formatter` (spec 02 §8). Throws INVALID_INPUT when the formatter can't parse the input, and also
 * when its output would not be the same SQL: different statements (a MySQL `DELIMITER //` script comes back with
 * `/ /`), a changed token, or a lost comment. The message never quotes the SQL.
 */
export function formatSql(
  sql: string,
  dialect: SqlDialect,
  options: { keywordCase: 'upper' | 'lower' | 'preserve'; indent: string },
): string {
  const useTabs = options.indent === '\t';
  const tabWidth = useTabs || !/^ +$/.test(options.indent) ? 2 : options.indent.length;
  const rules = rulesFor(dialect);
  let formatted: string;
  try {
    formatted = formatDialect(sql, {
      dialect: rules.formatter,
      keywordCase: options.keywordCase,
      tabWidth,
      useTabs,
      ...(rules.formatterParams ? { paramTypes: rules.formatterParams } : {}),
    });
  } catch {
    // The formatter's message quotes the SQL; the caller shows a toast with this one instead.
    throw suiteError('INVALID_INPUT', 'This SQL could not be formatted.');
  }
  const before = essence(sql, dialect);
  const after = essence(formatted, dialect);
  if (
    before.code.join('\n') !== after.code.join('\n') ||
    before.comments.join('\n') !== after.comments.join('\n')
  ) {
    throw suiteError('INVALID_INPUT', 'This SQL could not be formatted without changing it.');
  }
  return formatted;
}
