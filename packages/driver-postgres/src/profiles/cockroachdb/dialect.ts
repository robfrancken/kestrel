import { suiteError, type DataTypeSpec, type EditValue, type KillMode } from '@suite/contracts';
import type { Dialect } from '@suite/driver-api';

import { createPostgresDialect } from '#driver-postgres/dialect';
import { structureSql } from '#driver-postgres/dialect/structure';

// CockroachDB's Dialect (WP 5.6 plan §2.2, Task 4.3): Postgres's SQL with the cockroachdb SQL rules, auto-increment
// as `DEFAULT unique_rowid()` (Q6), every schema change outside a transaction, CockroachDB's type names and its
// CANCEL statements. It writes no security DDL (Q11). standard_conforming_strings is always on.

const t = (
  name: string,
  category: DataTypeSpec['category'],
  params: DataTypeSpec['params'] = 'none',
  extra: Partial<DataTypeSpec> = {},
): DataTypeSpec => ({ name, category, params, ...extra });

/** The type picker's types, by CockroachDB's own names. */
const COCKROACH_TYPES: readonly DataTypeSpec[] = [
  t('INT2', 'numeric', 'none', { aliases: ['SMALLINT'] }),
  t('INT4', 'numeric', 'none', { aliases: ['INTEGER'] }),
  t('INT8', 'numeric', 'none', { aliases: ['INT', 'BIGINT'] }),
  t('DECIMAL', 'numeric', 'precisionScale', { aliases: ['NUMERIC'] }),
  t('FLOAT4', 'numeric', 'none', { aliases: ['REAL'] }),
  t('FLOAT8', 'numeric', 'none', { aliases: ['FLOAT', 'DOUBLE PRECISION'] }),
  t('STRING', 'text', 'none', { aliases: ['TEXT'] }),
  t('VARCHAR', 'text', 'length', { defaultLength: 255, aliases: ['CHARACTER VARYING'] }),
  t('CHAR', 'text', 'length', { defaultLength: 1 }),
  t('BOOL', 'boolean', 'none', { aliases: ['BOOLEAN'] }),
  t('DATE', 'datetime'),
  t('TIME', 'datetime', 'precision'),
  t('TIMETZ', 'datetime', 'precision'),
  t('TIMESTAMP', 'datetime', 'precision'),
  t('TIMESTAMPTZ', 'datetime', 'precision'),
  t('INTERVAL', 'datetime'),
  t('JSONB', 'json', 'none', { aliases: ['JSON'] }),
  t('UUID', 'uuid'),
  t('BYTES', 'binary', 'none', { aliases: ['BYTEA'] }),
  t('BIT', 'binary', 'length', { defaultLength: 1 }),
  t('VARBIT', 'binary', 'length'),
  t('INET', 'network'),
  t('GEOMETRY', 'geometry'),
  t('GEOGRAPHY', 'geometry'),
  t('INT8[]', 'array'),
  t('STRING[]', 'array'),
  t('TSVECTOR', 'other'),
  t('TSQUERY', 'other'),
  t('VECTOR', 'other', 'length'),
];

/** A CockroachDB session id: 128 bits as 32 hex digits, never reused. */
const SESSION_ID = /^[0-9a-f]{32}$/;

/**
 * Dialect.kill (feature killProcess): a process is a session (activity.ts), so a query is cancelled through its
 * session's id. Both statements answer no rows, and do nothing for a session that has gone.
 */
export function cockroachKillSql(
  target: { processId: string; mode: KillMode },
  literal: (value: EditValue) => string,
): string {
  if (!SESSION_ID.test(target.processId))
    throw suiteError('INVALID_INPUT', 'A CockroachDB session id is 32 hexadecimal digits.');
  const id = literal(target.processId);
  return target.mode === 'connection'
    ? `CANCEL SESSION IF EXISTS ${id}`
    : `CANCEL QUERIES IF EXISTS (SELECT query_id FROM [SHOW CLUSTER QUERIES] WHERE session_id = ${id})`;
}

/** The same for every server: CockroachDB's strings and SQL don't change with its version. */
export function cockroachdbDialectFor(): Dialect {
  const postgres = createPostgresDialect({ standardStrings: true });
  const dialect: Dialect = {
    ...postgres,
    engine: 'cockroachdb',
    sqlToolsDialect: 'cockroachdb',
    typeCatalog: () => COCKROACH_TYPES.map((type) => structuredClone(type)),
    // CockroachDB commits an open transaction before a schema change (autocommit_before_ddl).
    structure: (op, current) => ({
      ...structureSql(op, current, true, 'uniqueRowid'),
      transactional: false,
    }),
    kill: (target) => cockroachKillSql(target, (value) => postgres.literal(value)),
  };
  delete dialect.security;
  return dialect;
}
