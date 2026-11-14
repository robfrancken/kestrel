import {
  suiteError,
  type MonitorChangeArea,
  type ServerChangeRequest,
  type ServerChangeSet,
} from '@suite/contracts';

import type { CoreServices, OriginPort } from '#core/services';

// Monitor applet design §4.9 (WPs 16.18 and 16.20): {applet.monitor}'s changes to a Server (updates, a reboot, a
// restart, its watcher) are {applet.deploy}'s change sets, planned, approved by their hash at their rung and run as its
// jobs. Monitor asks here without importing deploy (applets never import each other): deploy registers its engine when
// its module loads, as it does for the server-apps seam (server-apps.ts). With none registered, a change is
// UNSUPPORTED.

/** A change {applet.monitor} asks for: one of its areas' requests. */
export type MonitorChangeRequest = Extract<ServerChangeRequest, { area: MonitorChangeArea }>;

export interface ServerChangeProvider {
  /** The change set, registered as the approval's preview. NOT_FOUND for a Server that isn't saved. */
  plan(
    serverId: string,
    request: MonitorChangeRequest,
    origin: OriginPort,
    signal?: AbortSignal,
  ): Promise<ServerChangeSet>;
  /** Walks its rung for the plan the user saw, then starts its job. PREVIEW_REQUIRED unless `hash` is still valid. */
  apply(
    changeSetId: string,
    hash: string,
    origin: OriginPort,
    signal?: AbortSignal,
  ): Promise<{ jobId: string }>;
}

export type ServerChangeResolver = (core: CoreServices) => ServerChangeProvider;

let registered: ServerChangeResolver | null = null;

/** Registers the engine; returns the function that unregisters it. */
export function registerServerChanges(resolver: ServerChangeResolver): () => void {
  registered = resolver;
  return () => {
    if (registered === resolver) registered = null;
  };
}

/** The core's change engine. UNSUPPORTED when no applet registered one. */
export function serverChanges(core: CoreServices): ServerChangeProvider {
  if (registered === null) throw suiteError('UNSUPPORTED', 'No applet changes Servers in this build');
  return registered(core);
}
