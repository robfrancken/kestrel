import { postgresql } from 'sql-formatter';

import { POSTGRES_RESERVED } from '../reserved';
import { rules as generic } from './generic';
import type { DialectRules } from './index';

// CockroachDB's SQL is part of these rules (WP 5.6 PR 2, approval change 6): its `b'…'` bytes, `[ … ]` statement
// sources, UPSERT, cluster settings, crdb_internal functions, EXPLAIN forms and SHOW BACKUP. Each touches only SQL that
// Postgres refuses, so a Postgres batch classifies as before or stricter, and a PostgreSQL connection that reaches
// CockroachDB is guarded whatever detection decides.
export const rules: DialectRules = {
  ...generic,
  dialect: 'postgres',
  backtickIdentifiers: false,
  escapeStrings: true,
  bytesLiterals: true,
  dollarQuotes: true,
  nestedComments: true,
  namedParameterPrefixes: '',
  // jsonb's `?`, `?|` and `?&`.
  questionMarkOperator: true,
  unicodeIdentifiers: true,
  // Unquoted names fold to lower case, so anything else must be quoted to stay itself.
  bareName: /^[a-z_][a-z0-9_$]*$/,
  reservedWords: POSTGRES_RESERVED,
  parenthesesHoldDelimiter: true,
  atomicBodies: true,
  copy: true,
  metaCommands: true,
  extraWrites: new Set(['UPSERT']),
  statementSources: true,
  // `EXPLAIN ANALYZE UPSERT …` and `EXPLAIN ANALYZE EXPORT …` explain what follows the options, never a read.
  strictExplain: true,
  sideEffectSchemas: new Set(['CRDB_INTERNAL']),
  unicodeEscapes: true,
  foldsToAscii: true,
  clusterSettings: true,
  externalShows: new Set(['BACKUP', 'BACKUPS']),
  sideEffectFunctions: new Set([
    'NEXTVAL',
    'SETVAL',
    'PG_TERMINATE_BACKEND',
    'PG_CANCEL_BACKEND',
    'PG_RELOAD_CONF',
    'PG_ROTATE_LOGFILE',
    'PG_PROMOTE',
    'PG_SWITCH_WAL',
    'LO_IMPORT',
    'LO_EXPORT',
    'LO_UNLINK',
    'LO_CREATE',
    'LO_FROM_BYTEA',
    'LO_PUT',
    'DBLINK_EXEC',
    'DBLINK',
    'LOWRITE',
    'LO_TRUNCATE',
    'LO_TRUNCATE64',
    'PG_FILE_WRITE',
    'PG_CREATE_LOGICAL_REPLICATION_SLOT',
    'PG_CREATE_PHYSICAL_REPLICATION_SLOT',
    'PG_DROP_REPLICATION_SLOT',
    'PG_LOGICAL_SLOT_GET_CHANGES',
    'PG_REPLICATION_SLOT_ADVANCE',
  ]),
  setConfig: true,
  // `standard_conforming_strings`.
  settingsDecideBackslash: true,
  formatter: postgresql,
  formatterParams: null,
};
