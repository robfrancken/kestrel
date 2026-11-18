import type { DriverCapabilities, DriverInfo, SuiteErrorException } from '@suite/contracts';
import type { ConnectParams, Dialect, DriverDescriptor, Introspector, ServerInfo } from '@suite/driver-api';

import type { CatalogLookup, ColumnResolver } from '../columns';
import type { PostgresServerInfo } from '../dialect';
import type { Catalog } from '../introspect/catalog';

// Engine profiles (WP 5.6 plan §2.1): one driver for PostgreSQL and the engines that speak its protocol. A profile is
// what an engine does differently from Postgres; the engine id picks it, and the server can move a PostgreSQL session
// to CockroachDB's (detect.ts).

export type ProfileId = 'postgres' | 'cockroachdb' | 'redshift';

/** Settings a session starts with: `-c` options in the startup packet, or set_config calls once connected. */
export interface StartupPlan {
  /** libpq `-c name=value` strings; [] sends no `options`. */
  options: string[];
  /** Each run as `SELECT set_config($1, $2, false)` once connected, with bound values. */
  afterConnect: { name: string; value: string }[];
  /** false: statement_timeout goes in `afterConnect` instead of the startup packet. */
  statementTimeoutAtStartup: boolean;
}

/** Result-column types: pg_type lookups (ColumnResolver), or a fixed table that asks the server nothing. */
export type ColumnTypes = Pick<ColumnResolver, 'describe' | 'typeOf'>;

/** The admin methods a profile may declare (WPs 5.9–5.11). */
export const ADMIN = [
  'explainPlan',
  'processList',
  'locks',
  'serverStatus',
  'serverVariables',
  'principals',
  'currentAccount',
  'privileges',
] as const satisfies readonly (keyof DriverDescriptor)[];

export type ProfileAdmin = Pick<DriverDescriptor, (typeof ADMIN)[number]>;

/** Its functions are plain values, called without `this`: the descriptor hands them on as they are. */
export interface PostgresProfile {
  /** Also the session's `ServerInfo.flavor` when it isn't Postgres. */
  readonly id: ProfileId;
  readonly info: DriverInfo;
  readonly capabilitiesFor: (server: ServerInfo) => DriverCapabilities;
  readonly startup: (params: ConnectParams) => StartupPlan;
  /** One row, with at least `pid` (the backend's id) and `database`; `serverInfo` reads the rest. */
  readonly factsSql: string;
  readonly serverInfo: (facts: Readonly<Record<string, string | null>>) => PostgresServerInfo;
  /** 'json': one json_agg cell per catalog query (Postgres, CockroachDB). 'plain': rows as text (Redshift). */
  readonly catalogRows: 'json' | 'plain';
  /**
   * Where a connection without TLS may go: anywhere, or only to this computer (a server here, or an SSH tunnel's local
   * end), for an engine reached across networks (Redshift). `loopback` refuses TLS mode disable elsewhere, and
   * `prefer`'s fallback to plain text.
   */
  readonly plaintext: 'any' | 'loopback';
  readonly introspector: (catalog: Catalog) => Introspector;
  readonly columnTypes: (lookup: CatalogLookup) => ColumnTypes;
  /** A statement's error; `cancelRequested` tells a user cancel from a statement timeout. */
  readonly mapError: (error: unknown, statement: string, cancelRequested?: boolean) => SuiteErrorException;
  readonly cancel: DriverDescriptor['cancel'];
  readonly dialect: (server: PostgresServerInfo | null) => Dialect;
  readonly admin: ProfileAdmin;
}
