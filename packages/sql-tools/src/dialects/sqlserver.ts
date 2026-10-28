import { transactsql } from 'sql-formatter';

import type { DialectRules } from './index';
import { rules as generic } from './generic';

// SQL Server and Azure SQL (WP 5.3): generic SQL with T-SQL's names, quotes and comments. WP 5.3 PR 2 adds GO batches
// and T-SQL classification.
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
  namedParameterPrefixes: ':',
  formatter: transactsql,
};
