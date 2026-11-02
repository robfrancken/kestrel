import type { DialectProfile } from '../protocol/profile';
import { createFakeDialect } from './dialect';

/**
 * The dialect profile that quotes and writes literals as `createFakeDialect` does (WP 5.1 §5.2): Postgres-style
 * quoting, typed date and time literals, bytes as '\x…' hex. Arrays have no rule: the profile writes none.
 */
export const FAKE_DIALECT_PROFILE: DialectProfile = {
  sqlToolsDialect: 'postgres',
  formatterLanguage: 'postgresql',
  identifier: { open: '"', close: '"' },
  string: { backslashEscapes: false, nationalPrefix: null },
  booleans: { true: 'TRUE', false: 'FALSE' },
  qualify: { database: false, schema: true },
  literals: {
    bigint: { form: 'number' },
    decimal: { form: 'number' },
    date: { form: 'typed', keyword: 'DATE' },
    time: { form: 'typed', keyword: 'TIME' },
    timestamp: { form: 'typed', keyword: 'TIMESTAMP' },
    timestampTz: { form: 'typed', keyword: 'TIMESTAMPTZ' },
    interval: { form: 'typed', keyword: 'INTERVAL' },
    json: { form: 'string' },
    bytes: { form: 'hex', prefix: "'\\x", suffix: "'" },
    other: { form: 'string' },
  },
  explainPrefix: 'EXPLAIN',
  typeCatalog: createFakeDialect().typeCatalog(),
  parameterStyle: 'questionMark',
};
