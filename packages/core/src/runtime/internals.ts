import { ftError, type ConnectionState, type FtError } from '@suite/contracts';

import type { ConnectionManager, OriginPort } from '../services';
import type { RuntimeConnectionManager } from './connection-manager';
import type { PromptManager } from './prompts';
import type { SshApi } from './ssh-api';

/**
 * What the runtime's handlers need beyond the frozen CoreServices interface (spec 02 §6.3): the prompt manager, the
 * full connection manager, and the hooks later slices use. Found through `services.connections`.
 */
export interface RuntimeInternals {
  prompts: PromptManager;
  connections: RuntimeConnectionManager;
  ssh: SshApi;
  /** Drops cached structure for a connection (after DDL; used by 1.6c and 1.6d). */
  invalidate(connectionId: string): void;
  connectionState(connectionId: string): { state: ConnectionState; error: FtError | null };
  /** Releases everything a window held: its prompts and its hold on open connections. */
  releaseOrigin(origin: OriginPort): Promise<void>;
  /** A JSON-safe view of every runtime, for diagnostics. */
  debugState(): unknown[];
}

const registry = new WeakMap<ConnectionManager, RuntimeInternals>();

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

export function runtimeInternals(services: { connections: ConnectionManager }): RuntimeInternals {
  const internals = registry.get(services.connections);
  if (!internals) throw ftError('INTERNAL', 'The connection runtime was not created by createRuntime');
  return internals;
}
