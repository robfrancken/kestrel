import { brand } from '@suite/brand';
import { formatDeepLink, isSuiteError, TEST_NAME_PATTERN, type SiteViewTab } from '@suite/contracts';
import type {
  CaptureBatch,
  CaptureSite,
  LocalUiEvent,
  LocalUiRoute,
  LoopbackRouter,
  RouterCert,
  RouterPages,
  RouterRoute,
  ShareEvent,
  ShareRoute,
} from '@suite/egress';

import type { CoreServices } from '#core/services';
import type { AppStore, SiteRecord, SystemChangeRow } from '#core/store/types';
import { routerUrl, siteHost } from './branches/names';

// The core's side of the `*.localhost` router (sites Phase 2 plan §3.2, builder's choices 5 and 6). The router itself
// runs on a worker thread (`@suite/egress`'s startLoopbackRouter); this keeps its route table in step with the sites,
// starts it with the first running site, restarts it on a new `sites.routerPort` (noticed at the next refresh or URL
// read: the core has no settings subscription), restarts it after a crash (1 s, 2 s, 4 s … up to 30 s), and gives up
// after five crashes in two minutes. A site's URL is the router's only while it listens on a port other than 80:
// `http://shop.localhost` has no port, which main's isAllowedExternalUrl refuses, so on 80 the site keeps its direct
// URL (the router still answers a typed address).
//
// Phase 3 (plan §3.2.2, §3.2.3): each site's `.test` name routes too while the system change covers it, and with the
// local CA on the router also serves HTTPS, with a leaf per site the core issues. The leaves go to the worker at every
// start (a restarted one included), on every route change and once a day. A site's URL is then https: on its `.test`
// name with names and the CA on, on its `.localhost` name with only the CA.
//
// Capture (capture and snapshot design §4.2): each site's capture mode goes to every worker it starts, a restarted one
// included, so capture never stops silently after a crash; each worker's batches go to onCaptured's listeners.
//
// #886's follow-up: the local web UIs (Mailpit's, RustFS's console) go behind the router too, each on its advertised
// port with a Host check, in front of a port only the core knows. They go to every worker it starts, and a UI route
// alone starts the router, as a running site does.

export type SiteRouterState = 'stopped' | 'listening' | 'portInUse' | 'failed';

export interface SiteRouterDeps {
  start(options: { port: number; httpsPort?: number; pages: RouterPages }): Promise<LoopbackRouter>;
  /** `sites.routerPort`. */
  port(): number;
  /** `sites.httpsPort` while the local CA is on, else null: no HTTPS. */
  httpsPort?: () => number | null;
  /** The leaves HTTPS serves, one per site. */
  certs?: () => Promise<RouterCert[]>;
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
  /**
   * The router's URL for a site while it listens, else null (the site's URL is then its direct one): https on `test`
   * (its `.test` name, when names are on) or else `host` while HTTPS serves, else http on `host`.
   */
  urlFor(host: string, test?: string | null): string | null;
  /** The hosts the router served lately (plan §3.6), for the idle watch. */
  onActivity(listener: (hosts: string[]) => void): void;
  /** A request waits for a suspended site at `host`. */
  onWake(listener: (host: string) => void): void;
  /** Replaces every share's listener in the router's worker (plan §3.4). */
  setShares(routes: readonly ShareRoute[]): void;
  /** A share's listener opened, couldn't, or closed at its expiry. */
  onShare(listener: (event: ShareEvent) => void): void;
  /** Replaces every local web UI's listener; every worker started later gets them too, and one alone starts it. */
  setLocalUis(routes: readonly LocalUiRoute[]): void;
  /** A local UI's listener opened, or couldn't. */
  onLocalUi(listener: (event: LocalUiEvent) => void): void;
  /** Replaces every site's capture mode, and how much of a body is kept; every worker started later gets it too. */
  setCapture(sites: readonly CaptureSite[], bodyBytes: number): void;
  /** Each batch of records the router's worker took, raw: the listener redacts before anything is stored. */
  onCaptured(listener: (batch: Omit<CaptureBatch, 'seq'>) => void): void;
  /**
   * The router's worker is gone (a crash, a replacement on a new port), whether or not another starts: every share
   * listener went with it.
   */
  onWorkerLost(listener: () => void): void;
  /** Its state changed: a site's URL is the router's only while it listens, so the sites' views change with it. */
  onState(listener: () => void): void;
  close(): Promise<void>;
}

const CRASH_WINDOW_MS = 120_000;
const MAX_CRASHES = 5;
const FIRST_RESTART_MS = 1_000;
const MAX_RESTART_MS = 30_000;
/** How often the leaves are sent again, so one past 60 days is issued afresh long before it expires. */
const RENEW_MS = 24 * 60 * 60 * 1000;

/**
 * The link to a site's view, which its page offers: `sites.openSite` for its Project environment. A main site resolves
 * through the environment's link; a branch site, which no link names, is named by id (02 §5.bb). `tab` opens that tab
 * of the view. Null for a site without a Project environment.
 */
export function openSiteLink(
  record: SiteRecord,
  store: Pick<AppStore, 'projects'>,
  tab?: SiteViewTab,
): string | null {
  const project = record.projectId === null ? null : store.projects.get(record.projectId);
  if (!project || record.environmentKey === null) return null;
  return formatDeepLink(
    {
      commandId: 'sites.openSite',
      project: project.data.lastGoodFile?.name ?? project.data.name,
      env: record.environmentKey,
      payload: {
        ...(record.branch === null ? {} : { siteId: record.id }),
        ...(tab === undefined ? {} : { tab }),
      },
    },
    brand.executableName,
  );
}

/**
 * A site's names (plan §3.2.2): `router`, every name the router routes for it; `test`, its `.test` name while the
 * `testNames` change covers it. Through a resolver that is every site's, branches too; through the hosts block, a main
 * site's only, and only while the block lists it.
 */
export function siteNames(
  record: SiteRecord,
  store: Pick<AppStore, 'sites' | 'projects'>,
  testNames: SystemChangeRow | null,
): { router: string[]; test: string[] } {
  const host = siteHost(record, store);
  const name = host.replace(/\.localhost$/, '.test');
  const covered =
    testNames !== null &&
    TEST_NAME_PATTERN.test(name) &&
    (testNames.mechanism !== 'hostsBlock' ||
      (record.branch === null && (testNames.details.names ?? []).includes(name)));
  return covered ? { router: [host, name], test: [name] } : { router: [host], test: [] };
}

/** The slug each site's leaf is for: its main site's, whose leaf covers its branches one label down. */
export function leafSlugs(store: Pick<AppStore, 'sites' | 'projects'>): string[] {
  const slugs = store.sites.list().map((record) => siteHost(record, store).split('.').at(-2) ?? '');
  return [...new Set(slugs)];
}

/** Every site's routes, one per name: the port it serves on (null while stopped), and the link its page offers. */
export function siteRoutes(
  store: Pick<AppStore, 'sites' | 'projects'>,
  servedPort: (siteId: string) => number | null,
  testNames: SystemChangeRow | null = null,
  wakes: (siteId: string) => boolean = () => false,
): RouterRoute[] {
  return store.sites.list().flatMap((record) => {
    const port = servedPort(record.id);
    const link = openSiteLink(record, store);
    // Phase 3 (plan §3.6): a suspended site's route asks to wake it.
    const wake = port === null && wakes(record.id) ? { wake: true } : {};
    return siteNames(record, store, testNames).router.map((host) => ({ host, port, link, ...wake }));
  });
}

export function createSiteRouter(deps: SiteRouterDeps): SiteRouter {
  const wantedHttps = (): number | null => deps.httpsPort?.() ?? null;
  let router: LoopbackRouter | null = null;
  /** The HTTPS port the running router was asked for (it may not have listened: its httpsPort says). */
  let askedHttps: number | null = null;
  let renewTimer: ReturnType<typeof setInterval> | null = null;
  const activityListeners: ((hosts: string[]) => void)[] = [];
  const wakeListeners: ((host: string) => void)[] = [];
  let shares: ShareRoute[] = [];
  const shareListeners: ((event: ShareEvent) => void)[] = [];
  let localUis: LocalUiRoute[] = [];
  const localUiListeners: ((event: LocalUiEvent) => void)[] = [];
  /** The capture modes, sent to every worker started; null until the core sets them. */
  let capture: { sites: CaptureSite[]; bodyBytes: number } | null = null;
  const capturedListeners: ((batch: Omit<CaptureBatch, 'seq'>) => void)[] = [];
  const lostListeners: (() => void)[] = [];
  /** Tells the shares that their listeners are gone, at once: a tunnel must never point at a freed port. */
  const workerLost = () => {
    for (const listener of lostListeners) listener();
  };
  /** Each certs() call's number, and the newest whose leaves were sent: an older result that lands later is dropped. */
  let certsAsked = 0;
  let certsSent = 0;
  let starting: Promise<void> | null = null;
  let state: SiteRouterState = 'stopped';
  const stateListeners: (() => void)[] = [];
  /** Every change of state but the core's close is told. */
  function setState(next: SiteRouterState): void {
    if (state === next) return;
    state = next;
    for (const listener of stateListeners) listener();
  }
  /** The port the router last failed on: a refresh doesn't try it again by itself. */
  let failedPort: number | null = null;
  let crashes: number[] = [];
  let restartTimer: ReturnType<typeof setTimeout> | null = null;
  let closed = false;

  /** Sends the leaves to `target`, if it serves HTTPS and is still the router once they're issued. */
  function sendCerts(target: LoopbackRouter): void {
    if (target.httpsPort === null || !deps.certs) return;
    const asked = ++certsAsked;
    deps.certs().then(
      (certs) => {
        if (router !== target || asked < certsSent) return;
        certsSent = asked;
        target.setCerts(certs);
      },
      (error: unknown) =>
        deps.logger.warn('The site router’s certificates could not be issued', {
          code: isSuiteError(error) ? error.code : undefined,
        }),
    );
  }

  function stopRenewing(): void {
    if (renewTimer) clearInterval(renewTimer);
    renewTimer = null;
  }

  async function start(port: number): Promise<void> {
    const httpsPort = wantedHttps();
    try {
      const started = await deps.start({
        port,
        ...(httpsPort === null ? {} : { httpsPort }),
        pages: deps.pages(),
      });
      if (closed) return await started.close();
      router = started;
      askedHttps = httpsPort;
      setState('listening');
      failedPort = null;
      started.onExit(() => crashed(started));
      started.onActivity((hosts) => {
        for (const listener of activityListeners) listener(hosts);
      });
      started.onWake((host) => {
        for (const listener of wakeListeners) listener(host);
      });
      started.onShare((event) => {
        for (const listener of shareListeners) listener(event);
      });
      started.onLocalUi((event) => {
        for (const listener of localUiListeners) listener(event);
      });
      started.onCaptured((batch) => {
        for (const listener of capturedListeners) listener(batch);
      });
      if (capture !== null) started.setCapture(capture.sites, capture.bodyBytes);
      // Shares set while no worker ran (a lost one ended its own).
      if (shares.length > 0) started.setShares(shares);
      if (localUis.length > 0) started.setLocalUis(localUis);
      started.setRoutes(deps.routes());
      sendCerts(started);
      stopRenewing();
      renewTimer = setInterval(() => {
        if (router) sendCerts(router);
      }, RENEW_MS);
    } catch (error) {
      if (closed) return;
      const inUse = isSuiteError(error) && error.data?.['reason'] === 'routerPortInUse';
      setState(inUse ? 'portInUse' : 'failed');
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
    setState('stopped');
    stopRenewing();
    workerLost();
    const now = Date.now();
    crashes = [...crashes.filter((at) => now - at < CRASH_WINDOW_MS), now];
    deps.logger.warn('The site router stopped', { crashes: crashes.length });
    if (crashes.length >= MAX_CRASHES) {
      setState('failed');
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
      if (current.port === port && askedHttps === wantedHttps()) {
        current.setRoutes(deps.routes());
        return sendCerts(current);
      }
      router = null;
      setState('stopped');
      stopRenewing();
      workerLost();
      return launch(() => current.close());
    }
    if (failedPort === port && (state === 'portInUse' || state === 'failed')) return;
    if (state === 'failed') crashes = [];
    if (localUis.length > 0 || deps.routes().some((route) => route.port !== null)) launch();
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
        setState('stopped');
        launch();
      }
    },

    state: () => ({ state, port: router?.port ?? deps.port() }),

    onActivity: (listener) => void activityListeners.push(listener),
    onWake: (listener) => void wakeListeners.push(listener),
    setShares(routes) {
      shares = [...routes];
      router?.setShares(shares);
    },
    onShare: (listener) => void shareListeners.push(listener),
    setLocalUis(routes) {
      localUis = [...routes];
      if (router) router.setLocalUis(localUis);
      else refresh();
    },
    onLocalUi: (listener) => void localUiListeners.push(listener),
    setCapture(sites, bodyBytes) {
      capture = { sites: [...sites], bodyBytes };
      router?.setCapture(capture.sites, bodyBytes);
    },
    onCaptured: (listener) => void capturedListeners.push(listener),
    onWorkerLost: (listener) => void lostListeners.push(listener),
    onState: (listener) => void stateListeners.push(listener),

    urlFor(host, test = null) {
      // A changed sites.routerPort, or the CA turned on or off, shows here first when no site event came since.
      if (router && (router.port !== deps.port() || askedHttps !== wantedHttps())) refresh();
      if (!router || state !== 'listening') return null;
      const { httpsPort } = router;
      if (httpsPort !== null) return `https://${test ?? host}${httpsPort === 443 ? '' : `:${httpsPort}`}`;
      return router.port !== 80 ? routerUrl(host, router.port) : null;
    },

    async close() {
      closed = true;
      if (restartTimer) clearTimeout(restartTimer);
      restartTimer = null;
      stopRenewing();
      await starting;
      const current = router;
      router = null;
      // The core is closing: nothing to tell.
      state = 'stopped';
      await current?.close();
    },
  };
}
