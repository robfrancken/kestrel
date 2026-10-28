import { mysql } from 'sql-formatter';

import { MYSQL_RESERVED } from '../reserved';
import { rules as generic } from './generic';
import type { DialectRules } from './index';

export const rules: DialectRules = {
  ...generic,
  dialect: 'mysql',
  bareName: /^[A-Za-z_][A-Za-z0-9_$]*$/,
  reservedWords: MYSQL_RESERVED,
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
  startupRefusesUse: true,
  mysqlSet: true,
  formatter: mysql,
  formatterParams: null,
};
