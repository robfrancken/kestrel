import { sql } from 'sql-formatter';

import { POSTGRES_RESERVED, SQLITE_RESERVED } from '../reserved';
import type { DialectRules } from './index';

/** Standard SQL, and the base every other dialect overrides. */
export const rules: DialectRules = {
  dialect: 'generic',
  identifierQuote: '"',
  backtickIdentifiers: true,
  bracketIdentifiers: false,
  doubleQuotedStrings: false,
  backslashEscapes: false,
  escapeStrings: false,
  dollarQuotes: false,
  hashComments: false,
  dashCommentNeedsSpace: false,
  nestedComments: false,
  executableComments: false,
  mariadbExecutableComments: false,
  userVariables: false,
  namedParameterPrefixes: ':@$',
  questionMarkOperator: false,
  unicodeIdentifiers: false,
  bareName: /^[A-Za-z_][A-Za-z0-9_]*$/,
  // Without a dialect, a word reserved by either of the standard-leaning engines is quoted.
  reservedWords: new Set([...POSTGRES_RESERVED, ...SQLITE_RESERVED]),
  parenthesesHoldDelimiter: false,
  atomicBodies: false,
  triggerBodies: false,
  copy: false,
  metaCommands: false,
  delimiterDirective: false,
  selectInto: 'createsTable',
  sideEffectFunctions: new Set(),
  setConfig: false,
  mysqlExplain: false,
  explainAnalyzeRuns: true,
  pragmas: false,
  attach: false,
  setPassword: false,
  settingsDecideBackslash: false,
  mysqlSet: false,
  refusedStartupFunctions: new Set(),
  formatter: sql,
  formatterParams: { positional: true, named: [':'] },
};
