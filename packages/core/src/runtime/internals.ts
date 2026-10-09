import { ftError, type ConnectionState, type FtError } from '@suite/contracts';

import type { ConnectionManager, OriginPort } from '../services';
import type { RuntimeConnectionManager } from './connection-manager';
import type { PromptManager } from './prompts';
import type { QueryRunner } from './query/runner';
import type { SshApi } from './ssh-api';

/**
 * What the runtime's handlers need beyond the frozen CoreServices interface (spec 02 §6.3): the prompt manager, the
 * full connection manager, and the hooks later slices use. Found through `services.connections`.
 */
export interface RuntimeInternals {
  prompts: PromptManager;
  connections: RuntimeConnectionManager;
  ssh: SshApi;
  /** query.run and query.cancel (1.6c). */
  queries: QueryRunner;
  /** Drops cached structure for a connection (after DDL; used by 1.6c and 1.6d). */
  invalidate(connectionId: string): void;
  connectionState(connectionId: string): { state: ConnectionState; error: FtError | null };
  /** Releases everything a window held: its prompts and its hold on open connections. */
  releaseOrigin(origin: OriginPort): Promise<void>;
  /** A JSON-safe view of every runtime, for diagnostics. */
  debugState(): unknown[];
}

const registry = new WeakMap<ConnectionManager, Omit<RuntimeInternals, 'queries'>>();
const queryRunners = new WeakMap<ConnectionManager, QueryRunner>();

export function registerInternals(
  connections: RuntimeConnectionManager,
  prompts: PromptManager,
  ssh: SshApi,
): void {
  registry.set(connections, {
    prompts,
    connections,
    ssh,
    invalidate: (id) => connections.invalidate(id),
    connectionState: (id) => connections.connectionState(id),
    releaseOrigin: (origin) => connections.releaseOrigin(origin),
    debugState: () => connections.debugState(),
  });
}

/** Adds the query runner, which createRuntime builds after the connection manager. */
export function registerQueries(connections: ConnectionManager, queries: QueryRunner): void {
  queryRunners.set(connections, queries);
}

export function runtimeInternals(services: { connections: ConnectionManager }): RuntimeInternals {
  const internals = registry.get(services.connections);
  if (!internals) throw ftError('INTERNAL', 'The connection runtime was not created by createRuntime');
  return {
    ...internals,
    async releaseOrigin(origin) {
      queryRunners.get(services.connections)?.releaseOrigin(origin);
      await internals.releaseOrigin(origin);
    },
    get queries() {
      const queries = queryRunners.get(services.connections);
      if (!queries) throw ftError('INTERNAL', 'The query runner was not created by createRuntime');
      return queries;
    },
  };
}
