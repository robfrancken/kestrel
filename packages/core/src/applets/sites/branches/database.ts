import { suiteError, type StructureOperation } from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import type { RuntimeInternals } from '#core/runtime/internals';

// Local sites design §9.1 item 5, §4.7 and D12: a branch's own database. MySQL, MariaDB and Postgres databases are
// created and dropped only through the environment's linked `database` connection (whose secrets stay in the core) and
// the SQL safety gate, by the core's structure service: it quotes per dialect, runs the gate with origin `structure`
// (the spec's decision for `sites`) and tells the `database` applet's explorer. The plan shows the statements; apply
// checks the service would run exactly those, then runs them with the gate's token, so the plan was the preview.

/** The engine families a branch database can be: from the main .env's DB_CONNECTION. */
export type BranchEngine = 'sqlite' | 'mysql' | 'postgres';

/** DB_CONNECTION's family; null for a driver run branch doesn't know (it would share the main database). */
export function engineOf(driver: string): BranchEngine | null {
  switch (driver.toLowerCase()) {
    case 'sqlite':
      return 'sqlite';
    case 'mysql':
    case 'mariadb':
      return 'mysql';
    case 'pgsql':
    case 'postgres':
    case 'postgresql':
      return 'postgres';
    default:
      return null;
  }
}

/** Whether a saved connection's engine serves that family. */
export const servesEngine = (engine: BranchEngine, connectionEngine: string): boolean =>
  engine === 'mysql'
    ? connectionEngine === 'mysql' || connectionEngine === 'mariadb'
    : connectionEngine === engine;

/** The family's port when a connection or a .env leaves it out. */
const DEFAULT_PORT: Readonly<Record<Exclude<BranchEngine, 'sqlite'>, number>> = {
  mysql: 3306,
  postgres: 5432,
};

/** A host as compared: lower case, without IPv6 brackets, and every loopback name alike. */
function hostKey(host: string): string {
  const bare = host.toLowerCase().replace(/^\[(.*)\]$/, '$1');
  return bare === 'localhost' || bare === '::1' || /^127\./.test(bare) ? 'localhost' : bare;
}

/**
 * Whether the linked connection reaches the server the .env names: CREATE runs through the connection, migrate through
 * DB_HOST and DB_PORT (Laravel's 127.0.0.1 and the engine's port when the .env leaves them out).
 */
export function sameServer(
  engine: Exclude<BranchEngine, 'sqlite'>,
  connection: { host: string | null; port: number | null },
  env: { DB_HOST?: string; DB_PORT?: string },
): boolean {
  const port = DEFAULT_PORT[engine];
  return (
    hostKey(connection.host ?? 'localhost') === hostKey(env.DB_HOST || '127.0.0.1') &&
    (connection.port ?? port) === (env.DB_PORT ? Number(env.DB_PORT) : port)
  );
}

/**
 * The database name quoted for its dialect, as the plan shows it. branchDatabaseName allows [a-z0-9_] only, so no
 * escaping is needed; a name from anywhere else is refused. What runs is the structure service's own, compared first.
 */
function quoted(engine: BranchEngine, name: string): string {
  if (!/^[a-z0-9_]{1,63}$/.test(name))
    throw suiteError('INVALID_INPUT', 'A branch database name is lowercase letters, digits and underscores');
  return engine === 'postgres' ? `"${name}"` : `\`${name}\``;
}

export const createStatement = (engine: BranchEngine, name: string): string =>
  `CREATE DATABASE ${quoted(engine, name)}`;
export const dropStatement = (engine: BranchEngine, name: string): string =>
  `DROP DATABASE ${quoted(engine, name)}`;

const createOp = (name: string): StructureOperation => ({ kind: 'createDatabase', name, options: {} });
const dropOp = (name: string): StructureOperation => ({
  kind: 'dropObject',
  ref: { connectionId: '', database: null, schema: null, name, kind: 'database' },
  cascade: false,
});

export interface DatabaseSql {
  /** Runs CREATE DATABASE (or DROP DATABASE) on the connection, as the plan showed it. */
  create(connectionId: string, engine: BranchEngine, name: string): Promise<void>;
  drop(connectionId: string, engine: BranchEngine, name: string): Promise<void>;
}

/** Branch database SQL through the structure service, on the connection the applying window opens. */
export function databaseSql(
  internals: Pick<RuntimeInternals, 'connections' | 'structure'>,
  origin: OriginPort,
): DatabaseSql {
  async function run(connectionId: string, op: StructureOperation, expected: string): Promise<void> {
    if (!internals.connections.info(connectionId)) await internals.connections.open(connectionId, origin);
    const preview = await internals.structure.preview(connectionId, null, op);
    if (preview.statements.length !== 1 || preview.statements[0] !== expected)
      throw suiteError('PREVIEW_REQUIRED', 'The SQL to run differs from the plan’s. Plan the run again.');
    const result = await internals.structure.apply(connectionId, null, op, preview.confirmation?.token);
    if (result.status !== 'applied')
      throw suiteError('CONFIRMATION_REQUIRED', 'The safety gate asked again for SQL the plan showed');
  }
  return {
    create: (connectionId, engine, name) => run(connectionId, createOp(name), createStatement(engine, name)),
    drop: (connectionId, engine, name) => run(connectionId, dropOp(name), dropStatement(engine, name)),
  };
}
