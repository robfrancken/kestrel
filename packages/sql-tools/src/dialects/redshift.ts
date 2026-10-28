import { redshift } from 'sql-formatter';

import { POSTGRES_RESERVED, REDSHIFT_RESERVED } from '../reserved';
import type { DialectRules } from './index';
import { rules as postgres } from './postgres';

// Amazon Redshift (WP 5.6): it speaks PostgreSQL 8.0's protocol, so it starts from the Postgres rules, with
// sql-formatter's redshift language. The Postgres rules' CockroachDB forms stay on: they only make Redshift stricter.
export const rules: DialectRules = {
  ...postgres,
  dialect: 'redshift',
  // Q8: a backslash escapes in a plain string, and E'…' doesn't exist (inferred from the docs). Statements split this
  // way, and each batch is also lexed as Postgres does, where a disagreement is unknown and destructive.
  backslashEscapes: true,
  escapeStrings: false,
  alsoLexedAs: 'postgres',
  // PostgreSQL 8.0's lexer: b'…', B'…' and X'…' are bit and hex strings without escapes, and there are no bytes.
  bytesLiterals: false,
  bitStrings: true,
  // Redshift has no jsonb `?` operators: a `?` is always a parameter.
  questionMarkOperator: false,
  reservedWords: new Set([...POSTGRES_RESERVED, ...REDSHIFT_RESERVED]),
  // No COPY … FROM STDIN: every COPY reaches S3 or another host, and is unknown.
  copy: false,
  sideEffectFunctions: new Set([
    ...postgres.sideEffectFunctions,
    'CHANGE_QUERY_PRIORITY',
    'CHANGE_SESSION_PRIORITY',
    'CHANGE_USER_PRIORITY',
  ]),
  // UNLOAD … CLEANPATH and ALLOWOVERWRITE delete the S3 objects already at the target.
  dataLossOptions: new Map([['UNLOAD', new Set(['CLEANPATH', 'ALLOWOVERWRITE'])]]),
  formatter: redshift,
};
