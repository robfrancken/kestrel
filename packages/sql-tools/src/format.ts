import { ftError } from '@freetable/contracts';
import {
  formatDialect,
  mariadb,
  mysql,
  postgresql,
  sql as genericDialect,
  sqlite,
  type DialectOptions,
} from 'sql-formatter';

import type { SqlDialect } from './types';

const DIALECTS: Record<SqlDialect, DialectOptions> = {
  postgres: postgresql,
  mysql,
  mariadb,
  sqlite,
  generic: genericDialect,
};

/** Formats SQL with `sql-formatter`. Throws INVALID_INPUT when the formatter cannot parse it (spec 02 §8). */
export function formatSql(
  sql: string,
  dialect: SqlDialect,
  options: { keywordCase: 'upper' | 'lower' | 'preserve'; indent: string },
): string {
  const useTabs = options.indent === '\t';
  const tabWidth = useTabs || !/^ +$/.test(options.indent) ? 2 : options.indent.length;
  try {
    return formatDialect(sql, {
      dialect: DIALECTS[dialect],
      keywordCase: options.keywordCase,
      tabWidth,
      useTabs,
    });
  } catch {
    // The formatter's message quotes the SQL; the caller shows a toast with this one instead.
    throw ftError('INVALID_INPUT', 'This SQL could not be formatted.');
  }
}
