import { brand } from '@suite/brand';
import { formatDeepLink, isSuiteError } from '@suite/contracts';
import type { LoopbackRouter, RouterPages, RouterRoute } from '@suite/egress';

import type { CoreServices } from '#core/services';
import type { AppStore, SiteRecord } from '#core/store/types';
import { routerUrl, siteHost } from './branches/names';

// The core's side of the `*.localhost` router (sites Phase 2 plan §3.2, builder's choices 5 and 6). The router itself
// runs on a worker thread (`@suite/egress`'s startLoopbackRouter); this keeps its route table in step with the sites,
// starts it with the first running site, restarts it on a new `sites.routerPort` (noticed at the next refresh or URL
// read: the core has no settings subscription), restarts it after a crash (1 s, 2 s, 4 s … up to 30 s), and gives up
// after five crashes in two minutes. A site's URL is the router's only while it listens on a port other than 80:
// `http://shop.localhost` has no port, which main's isAllowedExternalUrl refuses, so on 80 the site keeps its direct
// URL (the router still answers a typed address).

export type SiteRouterState = 'stopped' | 'listening' | 'portInUse' | 'failed';

export interface SiteRouterDeps {
  start(options: { port: number; pages: RouterPages }): Promise<LoopbackRouter>;
  /** `sites.routerPort`. */
  port(): number;
  pages(): RouterPages;
  /** Every site's route, as it is now. */
  routes(): RouterRoute[];
  logger: Pick<CoreServices['logger'], 'warn'>;
}

export interface SiteRouter {
  /** Sends the current routes: starts the router when a site runs, restarts it on a new `sites.routerPort`. */
  refresh(): void;
  /** Starts again after `portInUse` or `failed` (the health ladder's fix). */
  retry(): void;
  state(): { state: SiteRouterState; port: number };
  /** The router's URL for a host while it listens, else null (the site's URL is then its direct one). */
  urlFor(host: string): string | null;
  close(): Promise<void>;
}

const CRASH_WINDOW_MS = 120_000;
const MAX_CRASHES = 5;
const FIRST_RESTART_MS = 1_000;
const MAX_RESTART_MS = 30_000;

/**
 * The link a site's page offers: `sites.openSite` for its Project environment, which resolves the site through the
 * environment's link (the command takes no site id); null for a site without one.
 */
function openSiteLink(record: SiteRecord, store: Pick<AppStore, 'projects'>): string | null {
  const project = record.projectId === null ? null : store.projects.get(record.projectId);
  if (!project || record.environmentKey === null) return null;
  return formatDeepLink(
    {
      commandId: 'sites.openSite',
      project: project.data.lastGoodFile?.name ?? project.data.name,
      env: record.environmentKey,
      payload: {},
    },
    brand.executableName,
  );
}

/** Every site's route: its host, the port it serves on (null while stopped), and the link its page offers. */
export function siteRoutes(
  store: Pick<AppStore, 'sites' | 'projects'>,
  servedPort: (siteId: string) => number | null,
): RouterRoute[] {
  return store.sites.list().map((record) => ({
    host: siteHost(record, store),
    port: servedPort(record.id),
    link: openSiteLink(record, store),
  }));
}

export function createSiteRouter(deps: SiteRouterDeps): SiteRouter {
  let router: LoopbackRouter | null = null;
  let starting: Promise<void> | null = null;
  let state: SiteRouterState = 'stopped';
  /** The port the router last failed on: a refresh doesn't try it again by itself. */
  let failedPort: number | null = null;
  let crashes: number[] = [];
  let restartTimer: ReturnType<typeof setTimeout> | null = null;
  let closed = false;

  async function start(port: number): Promise<void> {
    try {
      const started = await deps.start({ port, pages: deps.pages() });
      if (closed) return await started.close();
      router = started;
      state = 'listening';
      failedPort = null;
      started.onExit(() => crashed(started));
      started.setRoutes(deps.routes());
    } catch (error) {
      if (closed) return;
      const inUse = isSuiteError(error) && error.data?.['reason'] === 'routerPortInUse';
      state = inUse ? 'portInUse' : 'failed';
      failedPort = port;
      deps.logger.warn('The site router could not start', {
        code: isSuiteError(error) ? error.code : undefined,
      });
    }
  }

  /** Runs one start at a time; `before` (closing the old router) runs first. */
  function launch(before?: () => Promise<void>): void {
    if (closed || starting) return;
    starting = (async () => {
      await before?.();
      await start(deps.port());
    })().finally(() => {
      starting = null;
    });
  }

  function crashed(which: LoopbackRouter): void {
    if (closed || router !== which) return;
    router = null;
    state = 'stopped';
    const now = Date.now();
    crashes = [...crashes.filter((at) => now - at < CRASH_WINDOW_MS), now];
    deps.logger.warn('The site router stopped', { crashes: crashes.length });
    if (crashes.length >= MAX_CRASHES) {
      state = 'failed';
      failedPort = deps.port();
      return;
    }
    const delay = Math.min(FIRST_RESTART_MS * 2 ** (crashes.length - 1), MAX_RESTART_MS);
    restartTimer = setTimeout(() => {
      restartTimer = null;
      launch();
    }, delay);
  }

  function refresh(): void {
    if (closed || starting || restartTimer) return;
    const port = deps.port();
    const current = router;
    if (current) {
      if (current.port === port) return current.setRoutes(deps.routes());
      router = null;
      state = 'stopped';
      return launch(() => current.close());
    }
    if (failedPort === port && (state === 'portInUse' || state === 'failed')) return;
    if (state === 'failed') crashes = [];
    if (deps.routes().some((route) => route.port !== null)) launch();
  }

  return {
    refresh,

    retry() {
      if (closed) return;
      if (restartTimer) clearTimeout(restartTimer);
      restartTimer = null;
      failedPort = null;
      crashes = [];
      if (router === null) {
        state = 'stopped';
        launch();
      }
    },

    state: () => ({ state, port: router?.port ?? deps.port() }),

    urlFor(host) {
      // A changed sites.routerPort shows here first when no site event came since.
      if (router && router.port !== deps.port()) refresh();
      return router && state === 'listening' && router.port !== 80 ? routerUrl(host, router.port) : null;
    },

    async close() {
      closed = true;
      if (restartTimer) clearTimeout(restartTimer);
      restartTimer = null;
      await starting;
      const current = router;
      router = null;
      state = 'stopped';
      await current?.close();
    },
  };
}
