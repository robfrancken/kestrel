import type { SshSession } from '@suite/ssh';

import type { CoreServices } from '#core/services';

// Sites Phase 3 plan §3.5: where a Project environment's `.env` lives on its server, and which PHP its deploy recipe
// sets, is deploy's knowledge. `sites` compares a local site with it without importing deploy (applets never import
// each other): deploy registers a resolver when its module loads, as `sites` does for site targets (site-targets.ts),
// and the resolver brings deploy's own reader, which sends key names only. With no resolver, or none that knows the
// environment, the answer is null.

/** A `.env` on a server: its keys by name and emptiness, never a value. */
export interface ServerEnvKeys {
  file: string;
  exists: boolean;
  keys: { name: string; empty: boolean }[];
  truncated: boolean;
}

export interface EnvironmentTarget {
  /** The server the environment deploys to (the migrate one, with several). */
  serverId: string;
  /** The PHP line the deploy recipe sets ('8.3'), or null. */
  php: string | null;
  /** Reads the environment's `.env` keys over a session to `serverId`. */
  envKeys(session: SshSession, signal?: AbortSignal): Promise<ServerEnvKeys>;
}

export interface EnvironmentTargetQuery {
  projectId: string;
  environmentKey: string;
}

/** Null when it knows no deploy target for the environment. */
export type EnvironmentTargetResolver = (
  core: CoreServices,
  query: EnvironmentTargetQuery,
) => Promise<EnvironmentTarget | null>;

const resolvers = new Set<{ resolve: EnvironmentTargetResolver }>();

/** Registers a resolver; returns the function that unregisters it. */
export function registerEnvironmentTargets(resolver: EnvironmentTargetResolver): () => void {
  const entry = { resolve: resolver };
  resolvers.add(entry);
  return () => {
    resolvers.delete(entry);
  };
}

/** The first answer of the registered resolvers, asked in turn; null when none knows the environment, or none is registered. */
export async function resolveEnvironmentTarget(
  core: CoreServices,
  query: EnvironmentTargetQuery,
): Promise<EnvironmentTarget | null> {
  for (const { resolve } of [...resolvers]) {
    const target = await resolve(core, query);
    if (target !== null) return target;
  }
  return null;
}
