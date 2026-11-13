import type { DeployHistoryEntry, DeployLogSourceKind } from '@suite/contracts';
import type { SshSession } from '@suite/ssh';

import type { CoreServices } from '#core/services';

// Monitor applet design §3 (WP 16.2): which apps a Server runs, where each lives and which logs it writes, is deploy's
// knowledge. Another applet (monitor) asks here without importing deploy (applets never import each other): deploy
// registers a resolver when its module loads, as it does for environment targets (environment-targets.ts). With no
// resolver, or a Server deploy doesn't deploy to, the answer is none, and the asker finds apps its own way.

/** A log of the app as deploy resolves it, from its project file: one that can be read whatever the Server holds. */
export interface ServerAppLogSource {
  id: string;
  kind: DeployLogSourceKind;
  path: string;
  /** Read as root (`sudo -n`), or as the login. */
  root: boolean;
}

/** One Project environment's app on the Server. */
export interface ServerApp {
  projectId: string;
  environmentKey: string;
  /** The deploy path. */
  path: string;
  /** Where the live release runs: `<path>/current`, or `path` for the script strategy. */
  livePath: string;
  /** The app's `.env`, only for the mask on the Server: the core never reads it. Null when there is none. */
  envFile: string | null;
  logSources: ServerAppLogSource[];
  /** The releases deployed to it, newest first, from the history the Server keeps (deploy markers). */
  history: (session: SshSession, signal?: AbortSignal) => Promise<DeployHistoryEntry[]>;
}

/** The apps a resolver knows on the Server; none when it knows the Server deploys nothing. */
export type ServerAppsResolver = (core: CoreServices, serverId: string) => Promise<ServerApp[]>;

const resolvers = new Set<{ resolve: ServerAppsResolver }>();

/** Registers a resolver; returns the function that unregisters it. */
export function registerServerApps(resolver: ServerAppsResolver): () => void {
  const entry = { resolve: resolver };
  resolvers.add(entry);
  return () => {
    resolvers.delete(entry);
  };
}

/** Every registered resolver's apps on the Server, in the order they registered; none when none is registered. */
export async function resolveServerApps(core: CoreServices, serverId: string): Promise<ServerApp[]> {
  const apps: ServerApp[] = [];
  for (const { resolve } of [...resolvers]) apps.push(...(await resolve(core, serverId)));
  return apps;
}
