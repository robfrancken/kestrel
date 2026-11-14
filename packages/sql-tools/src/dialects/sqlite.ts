import { sqlite } from 'sql-formatter';

import { SQLITE_RESERVED } from '../reserved';
import { rules as generic } from './generic';
import type { DialectRules } from './index';

export const rules: DialectRules = {
  ...generic,
  dialect: 'sqlite',
  bracketIdentifiers: true,
  reservedWords: SQLITE_RESERVED,
  triggerBodies: true,
  // SQLite has no SELECT … INTO.
  selectInto: 'unknown',
  sideEffectFunctions: new Set(['LOAD_EXTENSION', 'WRITEFILE', 'EDIT']),
  // SQLite's EXPLAIN only compiles the statement.
  explainAnalyzeRuns: false,
  pragmas: true,
  attach: true,
  // `load_extension(...)` loads native code; the classifier sees only a SELECT.
  refusedStartupFunctions: new Set(['LOAD_EXTENSION']),
  formatter: sqlite,
  formatterParams: null,
};
