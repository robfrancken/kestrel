import type { ConnectionConfig, EngineId, EnvironmentTag, ResolvedLink } from '@suite/contracts';

// Query-lens design §4.2: the database connection a captured query belongs to, chosen from the links of the
// environment the run ran in, else from the saved connections. Pure: the flows that hand a query to the database applet
// (`code`'s Explain, `sites`' request inspector) gather the inputs, and picker.ts shows the menu or the picker this
// asks for.

const ENGINES = new Map<string, EngineId[]>([
  ['mysql', ['mysql', 'mariadb']],
  ['mariadb', ['mysql', 'mariadb']],
  ['pgsql', ['postgres']],
  ['sqlite', ['sqlite']],
]);

/** Spec §4.2: mysql and mariadb fit both MySQL-family engines; pgsql → postgres; sqlite → sqlite; else none. */
export function enginesForDriver(driver: string | undefined): EngineId[] {
  return ENGINES.get(driver ?? '') ?? [];
}

export interface ConnectionOption {
  connectionId: string;
  name: string;
  engine: EngineId;
  database: string | null;
  /** Its environment tag, which the picker shows, and which decides whether linking it is offered as a matter of course. */
  environment: EnvironmentTag;
  /** A SQLite connection's file, which the picker shows: a server's database file is only reachable through a copy. */
  file: string | null;
  /** Its database (a SQLite connection's file) is the one the query ran on. */
  matchesDatabase: boolean;
}

export type ConnectionChoice =
  | { kind: 'hidden' }
  | { kind: 'use'; connectionId: string }
  | { kind: 'menu'; options: ConnectionOption[] }
  | {
      kind: 'picker';
      reason: 'engineMismatch' | 'noLinks' | 'noProject';
      options: ConnectionOption[];
      /** Whether the picker offers to link its choice to the run's environment. */
      canLink: boolean;
    };

function option(config: ConnectionConfig, database: string | null | undefined): ConnectionOption {
  const own = config.engine === 'sqlite' ? config.file : config.database;
  return {
    connectionId: config.id,
    name: config.name,
    engine: config.engine,
    database: config.database,
    environment: config.environment,
    file: config.engine === 'sqlite' ? config.file : null,
    matchesDatabase: database != null && own === database,
  };
}

/** Sorted by rank, ties kept in the order they came (the user's order of saved connections). */
function ranked<T>(items: readonly T[], rank: (item: T) => number): T[] {
  return items
    .map((item, index) => ({ item, index, rank: rank(item) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map(({ item }) => item);
}

export function chooseConnection(input: {
  driver: string | undefined;
  database: string | null | undefined;
  /** projects.resolve's links for the run's environment; null outside a Project. */
  links: readonly ResolvedLink[] | null;
  connections: readonly ConnectionConfig[];
  /** The run's environment tag, which ranks saved connections of that environment higher. */
  environmentTag: EnvironmentTag | null;
}): ConnectionChoice {
  const engines = enginesForDriver(input.driver);
  if (engines.length === 0) return { kind: 'hidden' };
  const byId = new Map(input.connections.map((config) => [config.id, config]));
  const linked = (input.links ?? []).flatMap((link) => {
    const config =
      link.applet === 'database' && link.kind === 'connection' ? byId.get(link.targetId) : undefined;
    return config ? [config] : [];
  });
  const fitting = linked.filter((config) => engines.includes(config.engine));
  if (fitting.length === 1) return { kind: 'use', connectionId: fitting[0]!.id };
  if (fitting.length > 1)
    return {
      kind: 'menu',
      options: ranked(
        fitting.map((config) => option(config, input.database)),
        (o) => (o.matchesDatabase ? 0 : 1),
      ),
    };
  const saved = input.connections
    .filter((config) => engines.includes(config.engine))
    .map((config) => ({ config, option: option(config, input.database) }));
  const options = ranked(saved, ({ config, option: o }) =>
    o.matchesDatabase ? 0 : config.environment === input.environmentTag ? 1 : 2,
  ).map(({ option: o }) => o);
  if (input.links === null) return { kind: 'picker', reason: 'noProject', options, canLink: false };
  return { kind: 'picker', reason: linked.length > 0 ? 'engineMismatch' : 'noLinks', options, canLink: true };
}
