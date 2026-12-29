import type {
  CORE_METHODS,
  NodeRuntime,
  ParamsOf,
  PhpRuntime,
  Site,
  SiteRuntime,
  SuiteError,
} from '@suite/contracts';
import { defineStore } from 'pinia';
import { computed, shallowRef, watch } from 'vue';

import { inProjectScope, scopedProjectId, useProjectScope } from '#app/shared/composables/project-scope';
import type { FeatureContext } from '#app/shell/types';
import { manager, tryCore } from '../composables/context';

// The sites the core keeps (local sites design §4.2, §4.5), "This project" first for the window's Project, kept current
// by sites.changed and sites.state. Both are broadcast: a site outlives the window that started it. Start, stop and
// restart answer once spawned; readiness and trouble arrive as sites.state, never as a failed request.

type Methods = typeof CORE_METHODS;
export type CreateSiteParams = ParamsOf<Methods, 'sites.create'>;
export type SitePatch = ParamsOf<Methods, 'sites.update'>['patch'];

/** Each process's state and port: the site's URL is its web process's port once that process runs. */
export const servingOf = (runtime: SiteRuntime): string =>
  JSON.stringify(
    Object.entries(runtime.processes).map(([key, process]) => [key, process.state, process.port]),
  );

export const useSitesStore = defineStore('sites.manager', () => {
  const sites = shallowRef<Site[]>([]);
  const loaded = shallowRef(false);
  /** Why the last list failed, until one succeeds: the manager shows it with Retry instead of a blank pane. */
  const loadError = shallowRef<SuiteError | null>(null);
  const runtimes = shallowRef<{ php: PhpRuntime[]; node: NodeRuntime[] } | null>(null);

  /** The window's Project scope (UI-19): its Project, No project, or everything with the Projects lab off. */
  const scope = useProjectScope();
  /** The window's Project, while Projects are on. */
  const projectId = computed(() => scopedProjectId(scope.value));
  /** The sites the window lists: its Project's, or under No project those in no Project (principle 9). */
  const shown = computed(() => sites.value.filter((site) => inProjectScope(scope.value, [site.projectId])));

  const byId = (siteId: string | null): Site | null =>
    siteId === null ? null : (sites.value.find((site) => site.id === siteId) ?? null);

  function replace(site: Site): void {
    sites.value = sites.value.map((known) => (known.id === site.id ? site : known));
  }

  function setRuntime(siteId: string, runtime: SiteRuntime): void {
    const site = byId(siteId);
    if (site) replace({ ...site, runtime });
  }

  // A newer list wins over a slower older one (the Project changed while it loaded).
  let listed = 0;
  async function refresh(): Promise<void> {
    const ctx = manager();
    const asked = (listed += 1);
    const project = projectId.value;
    const list = await tryCore(
      'sites.error.load',
      () => ctx.core.sites.list(project === null ? {} : { projectId: project }),
      (error) => {
        if (asked === listed) loadError.value = error;
        return false;
      },
    );
    if (list === undefined || asked !== listed) return;
    sites.value = list;
    loaded.value = true;
    loadError.value = null;
  }

  /** One site again: its URL and runtime pick come from the core. Gone: dropped from the list. */
  async function refreshSite(siteId: string): Promise<void> {
    try {
      replace(await manager().core.sites.get({ siteId }));
    } catch {
      sites.value = sites.value.filter((site) => site.id !== siteId);
    }
  }

  async function loadRuntimes(refreshed = false): Promise<void> {
    const found = await tryCore('sites.error.runtimes', () =>
      manager().core.sites.runtimes(refreshed ? { refresh: true } : {}),
    );
    if (found) runtimes.value = found;
  }

  /** Whether it started (false when declined or refused). */
  /**
   * A start refused because the site's folder is gone: the site is read again, so the page says the folder is missing
   * (and its ladder reads again) instead of what it found before (hunt 7 S7). The toast still says why.
   */
  const folderGone =
    (siteId: string) =>
    (error: SuiteError): boolean => {
      if ((error.data as { reason?: unknown } | undefined)?.reason === 'folderMissing')
        void refreshSite(siteId);
      return false;
    };

  async function start(siteId: string, process?: string): Promise<boolean> {
    const runtime = await tryCore(
      'sites.error.start',
      () => manager().core.sites.start(process === undefined ? { siteId } : { siteId, process }),
      folderGone(siteId),
    );
    if (runtime) setRuntime(siteId, runtime);
    return runtime !== undefined;
  }

  async function restart(siteId: string, process?: string): Promise<void> {
    const runtime = await tryCore(
      'sites.error.restart',
      () => manager().core.sites.restart(process === undefined ? { siteId } : { siteId, process }),
      folderGone(siteId),
    );
    if (runtime) setRuntime(siteId, runtime);
  }

  async function stop(siteId: string, process?: string): Promise<void> {
    await tryCore('sites.error.stop', () =>
      manager().core.sites.stop(process === undefined ? { siteId } : { siteId, process }),
    );
  }

  /** Adds a site; it is in the list when this resolves. */
  async function create(params: CreateSiteParams): Promise<Site | undefined> {
    const site = await tryCore('sites.error.create', () => manager().core.sites.create(params));
    if (site) await refresh();
    return site;
  }

  async function update(siteId: string, patch: SitePatch): Promise<Site | undefined> {
    const site = await tryCore('sites.error.update', () => manager().core.sites.update({ siteId, patch }));
    if (site) replace(site);
    return site;
  }

  /** Forgets the site: it stops, its record and link go, and no file is touched (§4.2). */
  async function remove(siteId: string): Promise<boolean> {
    const done = await tryCore('sites.error.remove', async () => {
      await manager().core.sites.remove({ siteId });
      return true;
    });
    if (done) sites.value = sites.value.filter((site) => site.id !== siteId);
    return done === true;
  }

  function listen(ctx: FeatureContext): () => void {
    void refresh();
    const offs = [
      watch(projectId, () => void refresh()),
      ctx.core.on('sites.changed', ({ siteId, reason }) => {
        if (reason === 'updated') void refreshSite(siteId);
        else void refresh();
      }),
      ctx.core.on('sites.state', ({ siteId, runtime }) => {
        const site = byId(siteId);
        if (!site) return;
        const moved = servingOf(site.runtime) !== servingOf(runtime);
        setRuntime(siteId, runtime);
        if (moved) void refreshSite(siteId);
      }),
    ];
    return () => {
      for (const off of offs) off();
    };
  }

  return {
    sites,
    shown,
    loaded,
    loadError,
    runtimes,
    projectId,
    byId,
    refresh,
    loadRuntimes,
    start,
    restart,
    stop,
    create,
    update,
    remove,
    listen,
  };
});
