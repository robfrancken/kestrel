import { transactsql } from 'sql-formatter';

import type { DialectRules } from './index';
import { rules as generic } from './generic';

// SQL Server and Azure SQL (WP 5.3): T-SQL's names, quotes and comments, and scripts split into batches at GO lines,
// as SQL Server's own tools send them.
export const rules: DialectRules = {
  ...generic,
  dialect: 'sqlserver',
  identifierQuote: '[',
  bracketIdentifiers: true,
  // QUOTED_IDENTIFIER is on, so "…" is a name.
  doubleQuotedStrings: false,
  nestedComments: true,
  // `@x` and `@@x` are variables, never the user's parameters.
  userVariables: true,
  hashIdentifiers: true,
  nationalStrings: true,
  moneyLiterals: true,
  namedParameterPrefixes: ':',
  batchSeparator: true,
  semicolonEnds: false,
  // The driver refuses a batch over 64 MB (UTF-16), so a SQL file fails at the first such piece, not at its end.
  maxPieceBytes: 64 * 1024 * 1024,
  formatter: transactsql,
};
