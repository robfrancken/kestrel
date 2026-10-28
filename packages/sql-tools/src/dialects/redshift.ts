import { redshift } from 'sql-formatter';

import type { DialectRules } from './index';
import { rules as postgres } from './postgres';

// Amazon Redshift (WP 5.6): it speaks PostgreSQL 8.0's protocol, so it starts from the Postgres rules, with
// sql-formatter's redshift language. WP 5.6 PR 2 adds what Redshift reads differently (backslashes in strings, UNLOAD,
// COPY from S3).
export const rules: DialectRules = {
  ...postgres,
  dialect: 'redshift',
  // Redshift has no jsonb `?` operators: a `?` is always a parameter.
  questionMarkOperator: false,
  formatter: redshift,
};
