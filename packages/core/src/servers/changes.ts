import {
  suiteError,
  type MonitorChangeDetail,
  type ServerChangeSet,
  type MonitorWatcherChangeRequest,
  type ServerJob,
  type ServerMaintenanceRequest,
} from '@suite/contracts';

import type { CoreServices, OriginPort } from '#core/services';

// Monitor applet design §4.9 (WP 16.18): how {applet.monitor} changes a server without a second engine, and without
// importing {applet.deploy} (applets never import each other). {applet.deploy} registers its change-set engine here
// when its module loads, as it does the server-apps resolver (server-apps.ts). Through it {applet.monitor} plans
// updates, a reboot or a restart, and its watcher (§4.10, WP 16.20) (each a change set, shown exactly and approved by
// its hash at its rung), applies one, hears how its job ended, and cancels a scheduled reboot. Nothing here runs on
// its own.

/** What {applet.monitor} asks the engine for: a server's upkeep, or its watcher. */
export type MonitorChangeRequest = ServerMaintenanceRequest | MonitorWatcherChangeRequest;

/** A planned change: its change set as a window may show it, and what its area adds (the packages, stops or units). */
export interface PlannedServerChange {
  changeSet: ServerChangeSet;
  detail: MonitorChangeDetail;
}

export interface ServerChangeProvider {
  /** NOT_FOUND for a Server that isn't saved; INVALID_INPUT `sudoRequired` before anything is read, or the area's. */
  plan(
    serverId: string,
    request: MonitorChangeRequest,
    origin: OriginPort,
    signal?: AbortSignal,
  ): Promise<PlannedServerChange>;
  /** PREVIEW_REQUIRED unless `hash` is a planned change set's that is still valid; then its rung, then its job. */
  apply(
    changeSetId: string,
    hash: string,
    origin: OriginPort,
    signal?: AbortSignal,
  ): Promise<{ jobId: string }>;
  /** Calls `listener` once with the job as it ended; NOT_FOUND for a job the core doesn't know. */
  onJobEnd(jobId: string, listener: (job: ServerJob) => void): () => void;
  /** Cancels the reboot scheduled on the Server: INVALID_INPUT `noRebootScheduled` when none is. */
  cancelReboot(serverId: string, origin: OriginPort, signal?: AbortSignal): Promise<void>;
}

export type ServerChangeProviderFactory = (core: CoreServices) => ServerChangeProvider;

let registered: { create: ServerChangeProviderFactory } | null = null;

/** Registers the provider, in place of any before it; returns the function that unregisters it. */
export function registerServerChanges(create: ServerChangeProviderFactory): () => void {
  const entry = { create };
  registered = entry;
  return () => {
    if (registered === entry) registered = null;
  };
}

/** The registered provider for the core: UNSUPPORTED when none is. */
export function serverChanges(core: CoreServices): ServerChangeProvider {
  if (registered === null) throw suiteError('UNSUPPORTED', 'Server changes aren’t available in this version');
  return registered.create(core);
}
