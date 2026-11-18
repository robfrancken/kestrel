import type { ColumnDef, EditValue } from '@suite/contracts';
import type { Dialect, ServerInfo } from '@suite/driver-api';

import { securityPostgres } from '../security/ddl';
import { killSql } from './kill';
import { literal } from './literals';
import { qualify, quoteIdentifier, type StandardStrings } from './quote';
import { rowChangesSql } from './row-changes';
import { countSql, selectSql } from './select';
import { structureSql } from './structure';
import { POSTGRES_TYPES } from './types';

// The Postgres Dialect (spec 02 §7.5, WP 1.1 item 8). Pure and deterministic: the same input gives byte-identical SQL.

export interface PostgresDialectOptions {
  /** The session's `standard_conforming_strings`; null when unknown. */
  standardStrings: StandardStrings;
  /** The server's version (`server_version_num`), for the security DDL (WP 5.11); null or absent when unknown. */
  versionNumber?: number | null;
  /** The server's `scram_iterations` (16 and later), for password verifiers; null or absent when unknown. */
  scramIterations?: number | null;
}

/** A PostgresSession's `server` also carries what the dialect needs from the session (spec 02 §7.5). */
export interface PostgresServerInfo extends ServerInfo {
  standardStrings?: boolean;
  /** `scram_iterations`, which Postgres 16 added; null before (WP 5.11, review of #227). */
  scramIterations?: number | null;
}

export function createPostgresDialect(options: PostgresDialectOptions): Dialect {
  const { standardStrings } = options;
  const versionNumber = options.versionNumber ?? null;
  const iterations = options.scramIterations ?? null;
  return {
    engine: 'postgres',
    sqlToolsDialect: 'postgres',
    formatterLanguage: 'postgresql',
    quoteIdentifier,
    qualify,
    literal: (value: EditValue, column?: ColumnDef) => literal(value, standardStrings, column),
    select: (q) => selectSql(q, standardStrings),
    count: (q) => countSql(q, standardStrings),
    rowChanges: (input) => rowChangesSql(input, standardStrings),
    structure: (op, current) => structureSql(op, current, standardStrings),
    explain: (sql) => `EXPLAIN ${sql}`,
    typeCatalog: () => POSTGRES_TYPES.map((type) => structuredClone(type)),
    kill: (target) => killSql(target, (value) => literal(value, standardStrings)),
    security: (op) =>
      securityPostgres(op, { literal: (text) => literal(text, standardStrings), versionNumber, iterations }),
    parameterStyle: 'dollarNumber',
  };
}

export function postgresDialectFor(server: PostgresServerInfo | null): Dialect {
  const standardStrings = server?.standardStrings;
  return createPostgresDialect({
    standardStrings: typeof standardStrings === 'boolean' ? standardStrings : null,
    versionNumber: server?.versionNumber ?? null,
    scramIterations: typeof server?.scramIterations === 'number' ? server.scramIterations : null,
  });
}
