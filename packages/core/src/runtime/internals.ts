import { ftError } from '@suite/contracts';

import type { ConnectionManager, OriginPort } from '../services';
import type { PromptManager } from './prompts';

/**
 * What the runtime's handlers need beyond the frozen CoreServices interface (spec 02 §6.3): the prompt manager, and
 * the hooks later slices use. Found through `services.connections`, the manager createRuntime built.
 */
export interface RuntimeInternals {
  prompts: PromptManager;
  /** Drops cached structure and dialect state for a connection (after DDL; used by 1.6c and 1.6d). */
  invalidate(connectionId: string): void;
  /** Releases everything a window held: its prompts and its hold on open connections. */
  releaseOrigin(origin: OriginPort): Promise<void>;
}

const registry = new WeakMap<ConnectionManager, RuntimeInternals>();

export function registerInternals(connections: ConnectionManager, internals: RuntimeInternals): void {
  registry.set(connections, internals);
}

export function runtimeInternals(services: { connections: ConnectionManager }): RuntimeInternals {
  const internals = registry.get(services.connections);
  if (!internals) throw ftError('INTERNAL', 'The connection runtime was not created by createRuntime');
  return internals;
}
