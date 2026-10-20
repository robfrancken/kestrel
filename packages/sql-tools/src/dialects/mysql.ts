import { mysql } from 'sql-formatter';

import { rules as generic } from './generic';
import type { DialectRules } from './index';

export const rules: DialectRules = {
  ...generic,
  dialect: 'mysql',
  identifierQuote: '`',
  doubleQuotedStrings: true,
  backslashEscapes: true,
  hashComments: true,
  dashCommentNeedsSpace: true,
  executableComments: true,
  userVariables: true,
  namedParameterPrefixes: '',
  delimiterDirective: true,
  selectInto: 'mysqlTargets',
  mysqlExplain: true,
  setPassword: true,
  // `NO_BACKSLASH_ESCAPES`.
  settingsDecideBackslash: true,
  mysqlSet: true,
  formatter: mysql,
  formatterParams: null,
};
