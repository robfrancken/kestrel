import type { EngineId, ObjectKind } from '@suite/contracts';

import { useConnectionsStore } from '#app/shell/stores/connections';

// Which engine's options the object dialogs and sections offer (WP 5.6, review of #456): the server's engine, and the
// kinds each engine's DROP … CASCADE covers.

/**
 * The engine of the server a connection reached: its saved engine, except for a PostgreSQL connection detected as
 * CockroachDB. The core keeps that one's engine `postgres` and reports the server's version, `CockroachDB CCL v…`; it
 * takes CockroachDB's options, never PostgreSQL's own.
 */
export function serverEngine(connectionId: string): EngineId | null {
  const connections = useConnectionsStore();
  const info = connections.infos[connectionId];
  const engine = info?.engine ?? connections.byId(connectionId)?.engine ?? null;
  return engine === 'postgres' && info?.serverVersion.startsWith('CockroachDB') === true
    ? 'cockroachdb'
    : engine;
}

/**
 * The kinds whose DROP takes no CASCADE, on each engine whose DROP takes it: PostgreSQL's DROP DATABASE; CockroachDB's
 * DROP FUNCTION, PROCEDURE and TYPE, which it doesn't implement; Amazon Redshift's DROP PROCEDURE and DATABASE.
 */
const WITHOUT_CASCADE: Partial<Record<EngineId, ReadonlySet<ObjectKind>>> = {
  postgres: new Set(['database']),
  cockroachdb: new Set(['function', 'procedure', 'type']),
  redshift: new Set(['procedure', 'database']),
};

export function dropTakesCascade(engine: EngineId | null, kind: ObjectKind): boolean {
  const without = engine === null ? undefined : WITHOUT_CASCADE[engine];
  return without !== undefined && !without.has(kind);
}
