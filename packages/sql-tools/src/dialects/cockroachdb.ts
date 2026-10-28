import type { DialectRules } from './index';
import { rules as postgres } from './postgres';

// CockroachDB (WP 5.6): its own id for the callers that key by dialect, with the Postgres rules and formatter. WP 5.6
// PR 2 puts CockroachDB's SQL ([ … ] statement sources, b'…' bytes, UPSERT, cluster settings, crdb_internal calls)
// into the Postgres rules, so a PostgreSQL connection that reaches CockroachDB is guarded the same way.
export const rules: DialectRules = {
  ...postgres,
  dialect: 'cockroachdb',
};
