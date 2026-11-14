import {
  isLocalSnapshotTarget,
  suiteError,
  type ConnectionConfig,
  type EnvironmentTag,
  type Snapshot,
  type SnapshotAction,
} from '@suite/contracts';

import type { ShopTable } from '../fixtures/shop';
import { connectionLinks, projectView } from './projects';
import type { MockState } from './state';

// The mock's snapshot store and the rules a plan checks first (capture and snapshot design §11–§12): snapshots and
// plans in memory, and targets that must be local.

export const DUMP: Record<string, string> = {
  postgres: 'pg_dump',
  mysql: 'mysqldump',
  mariadb: 'mariadb-dump',
};
export const LOAD: Record<string, string[]> = {
  postgres: ['pg_restore', '--no-owner', '--no-privileges', '--dbname'],
  mysql: ['mysql'],
  mariadb: ['mariadb'],
};
/** Tables per tool run and per RENAME TABLE, so argv and SQL stay within the plan's bounds. */
const CHUNK = 50;

export interface Store {
  snapshots: Map<string, Snapshot>;
  plans: Map<string, { action: SnapshotAction; newId: string; hash: string }>;
}

const stores = new WeakMap<MockState, Store>();
export function storeOf(mock: MockState): Store {
  let store = stores.get(mock);
  if (!store) {
    store = { snapshots: new Map(), plans: new Map() };
    stores.set(mock, store);
  }
  return store;
}

export const refuse = (reason: string, message: string) =>
  suiteError('INVALID_INPUT', message, { data: { reason } });
export const short = (id: string): string => id.replaceAll('-', '').slice(-12);

export function quote(connection: ConnectionConfig, name: string): string {
  if (connection.engine === 'mysql' || connection.engine === 'mariadb')
    return `\`${name.replaceAll('`', '``')}\``;
  return `"${name.replaceAll('"', '""')}"`;
}

export function linkedTags(mock: MockState, connectionId: string): EnvironmentTag[] {
  return connectionLinks(mock, connectionId).flatMap((link) => {
    const record = mock.projectRecords.get(link.projectId);
    const found = record && projectView(mock, record).environments.find((e) => e.key === link.environmentKey);
    return found ? [found.tag] : [];
  });
}

export const isLocal = (mock: MockState, connection: ConnectionConfig): boolean =>
  isLocalSnapshotTarget({ tag: connection.environment, linkedTags: linkedTags(mock, connection.id) });

export function requireLocal(mock: MockState, connection: ConnectionConfig): void {
  if (!isLocal(mock, connection))
    throw refuse(
      'targetNotLocal',
      `${connection.name} isn’t a local database: snapshots write only to local ones`,
    );
}

export function tablesOf(mock: MockState, connection: ConnectionConfig, database: string): ShopTable[] {
  const found = mock.server(connection.id).databases.get(database);
  if (!found) throw suiteError('NOT_FOUND', `Database ${database} not found on ${connection.name}`);
  return [...found.schemas.values()]
    .filter((schema) => !schema.isSystem)
    .flatMap((schema) =>
      [...schema.relations.values()].filter((r) => r.kind === 'table').map((r) => r.table),
    );
}

export const exists = (mock: MockState, connection: ConnectionConfig, database: string): boolean =>
  mock.server(connection.id).databases.has(database);

export function snapshotOf(mock: MockState, snapshotId: string): Snapshot {
  const found = storeOf(mock).snapshots.get(snapshotId);
  if (!found) throw suiteError('NOT_FOUND', 'That snapshot no longer exists');
  return found;
}

export const chunks = <T>(items: readonly T[]): T[][] =>
  Array.from({ length: Math.ceil(items.length / CHUNK) }, (_, n) => items.slice(n * CHUNK, (n + 1) * CHUNK));
