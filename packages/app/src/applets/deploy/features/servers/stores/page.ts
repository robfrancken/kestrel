import {
  toSuiteError,
  type Server,
  type ServerManagedState,
  type ServerProbe,
  type SuiteError,
} from '@suite/contracts';
import { defineStore } from 'pinia';
import { shallowRef } from 'vue';

import type { FeatureContext } from '#app/shell/types';
import { servers } from '../composables/context';
import { isFinalJob } from '../composables/view';

// The Server on screen (deploy Phase 2 plan §3.1–§3.3, design §4.1 "Server page"): the saved Server, its read-only probe
// (deploy.servers.probe) and what {applet.deploy} manages on it (deploy.servers.state), with the sub-tab shown. A job
// that ends on it reads both again: it may have installed PHP, or rewritten a file.

export const SERVER_TABS = [
  'overview',
  'sites',
  'php',
  'services',
  'workers',
  'cron',
  'firewall',
  'activity',
] as const;
export type ServerTab = (typeof SERVER_TABS)[number];

export const useServerPageStore = defineStore('deploy.server.page', () => {
  const serverId = shallowRef<string | null>(null);
  /** null while it loads, and when no saved Server has the id (`missing`). */
  const server = shallowRef<Server | null>(null);
  const missing = shallowRef(false);
  const probe = shallowRef<ServerProbe | null>(null);
  const probing = shallowRef(false);
  /** Why the last probe failed (no connection, say); the Overview offers Refresh. */
  const probeError = shallowRef<SuiteError | null>(null);
  const state = shallowRef<ServerManagedState | null>(null);
  const tab = shallowRef<ServerTab>('overview');

  const shows = (id: string): boolean => serverId.value === id;

  async function loadServer(id: string): Promise<void> {
    const found = await servers()
      .core.servers.get({ id })
      .catch(() => null);
    if (!shows(id)) return;
    server.value = found;
    missing.value = found === null;
  }

  async function refreshProbe(): Promise<void> {
    const id = serverId.value;
    if (id === null) return;
    probing.value = true;
    try {
      const read = await servers().core.deploy.servers.probe({ serverId: id });
      if (shows(id)) [probe.value, probeError.value] = [read, null];
    } catch (error) {
      if (shows(id)) probeError.value = toSuiteError(error);
    } finally {
      if (shows(id)) probing.value = false;
    }
  }

  /** Quietly: the sections say when there is nothing to show. */
  async function refreshState(): Promise<void> {
    const id = serverId.value;
    if (id === null) return;
    const read = await servers()
      .core.deploy.servers.state({ serverId: id })
      .catch(() => null);
    if (shows(id) && read !== null) state.value = read;
  }

  function reset(): void {
    server.value = null;
    missing.value = false;
    probe.value = null;
    probing.value = false;
    probeError.value = null;
    state.value = null;
    tab.value = 'overview';
  }

  async function show(id: string): Promise<void> {
    if (shows(id)) return;
    serverId.value = id;
    reset();
    await Promise.all([loadServer(id), refreshProbe(), refreshState()]);
  }

  function hide(): void {
    serverId.value = null;
    reset();
  }

  function listen(ctx: FeatureContext): () => void {
    const offs = [
      ctx.core.on('servers.changed', ({ serverId: id }) => {
        if (shows(id)) void loadServer(id);
      }),
      ctx.core.on('deploy.job.changed', ({ job }) => {
        if (!shows(job.serverId) || !isFinalJob(job.state)) return;
        void refreshProbe();
        void refreshState();
      }),
    ];
    return () => {
      for (const off of offs) off();
      hide();
    };
  }

  return {
    serverId,
    server,
    missing,
    probe,
    probing,
    probeError,
    state,
    tab,
    show,
    hide,
    refreshProbe,
    refreshState,
    listen,
  };
});
