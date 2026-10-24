import {
  toSuiteError,
  type DeployEnvironmentSettings,
  type DeployProjectSection,
  type ManagedEnvironment,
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
// (deploy.servers.probe) and what {applet.deploy} manages on it (deploy.servers.state), with the sub-tab shown; and the
// project file of each linked environment (deploy.recipe.get), whose site, workers and cron the sections show
// read-only. A job that ends on it reads them again: it may have installed PHP, or rewritten a file. So does a
// project file that changed.

export const SERVER_TABS = [
  'overview',
  'provision',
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
  /** Each linked Project's `deploy` section; null when it has none, or an invalid one. */
  const recipes = shallowRef<ReadonlyMap<string, DeployProjectSection | null>>(new Map());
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
    if (!shows(id) || read === null) return;
    state.value = read;
    const projects = [...new Set(read.environments.map((env) => env.projectId))];
    const sections = await Promise.all(
      projects.map(async (projectId) => {
        const found = await servers()
          .core.deploy.recipe.get({ projectId })
          .catch(() => null);
        return [projectId, found?.section ?? null] as const;
      }),
    );
    if (shows(id)) recipes.value = new Map(sections);
  }

  /** What the environment's project file says, or null. */
  function settingsOf(env: ManagedEnvironment): DeployEnvironmentSettings | null {
    return recipes.value.get(env.projectId)?.environments[env.environmentKey] ?? null;
  }

  function reset(): void {
    server.value = null;
    missing.value = false;
    probe.value = null;
    probing.value = false;
    probeError.value = null;
    state.value = null;
    recipes.value = new Map();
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
      ctx.core.on('projects.changed', () => void refreshState()),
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
    recipes,
    tab,
    settingsOf,
    show,
    hide,
    refreshProbe,
    refreshState,
    listen,
  };
});
