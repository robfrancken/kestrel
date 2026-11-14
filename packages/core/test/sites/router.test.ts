import { brand } from '@suite/brand';
import { parseDeepLink, suiteError } from '@suite/contracts';
import type {
  CaptureBatch,
  CaptureSite,
  LocalUiEvent,
  LocalUiRoute,
  LoopbackRouter,
  RouterPages,
  RouterRoute,
} from '@suite/egress';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createSiteRouter, openSiteLink, siteRoutes, type SiteRouterDeps } from '#core/applets/sites/router';
import { routerPages } from '#core/applets/sites/router-pages';
import { createMemoryStore } from '#core/store/memory';
import type { SiteRecord } from '#core/store/types';

// Sites Phase 2 plan §3.2 and builder's choices 5 and 6 (WP 13.9b): the core's side of the `*.localhost` router. It
// starts with the first running site, follows every site's state, restarts on a new `sites.routerPort`, backs off
// after a crash and gives up after five in two minutes; a site's URL is the router's only while it listens.

interface Started {
  port: number;
  routes: RouterRoute[][];
  /** Each setCapture call: the sites and the body bytes. */
  capture: [CaptureSite[], number][];
  /** Hands the core a batch, as the worker does. */
  captured(batch: Omit<CaptureBatch, 'seq'>): void;
  /** Each setLocalUis call. */
  localUis: LocalUiRoute[][];
  /** Tells the core a local UI's listener opened or couldn't, as the worker does. */
  localUi(event: LocalUiEvent): void;
  exit(error?: Error): void;
  closed: boolean;
}

/** A fake startLoopbackRouter: records what each started router was given, and lets a test end one. */
function fakeStarter(refuse?: (port: number) => Error | null) {
  const started: Started[] = [];
  const start: SiteRouterDeps['start'] = ({ port }) => {
    const failure = refuse?.(port) ?? null;
    if (failure) return Promise.reject(failure);
    const listeners: ((error: Error | null) => void)[] = [];
    const capturedListeners: ((batch: Omit<CaptureBatch, 'seq'>) => void)[] = [];
    const uiListeners: ((event: LocalUiEvent) => void)[] = [];
    const entry: Started = {
      port,
      routes: [],
      capture: [],
      captured: (batch) => capturedListeners.forEach((l) => l(batch)),
      localUis: [],
      localUi: (event) => uiListeners.forEach((l) => l(event)),
      exit: (error) => listeners.forEach((l) => l(error ?? null)),
      closed: false,
    };
    started.push(entry);
    const router: LoopbackRouter = {
      port,
      httpsPort: null,
      httpsError: null,
      setRoutes: (routes) => void entry.routes.push([...routes]),
      setCerts: () => undefined,
      setShares: () => undefined,
      onShare: () => undefined,
      setLocalUis: (routes) => void entry.localUis.push([...routes]),
      onLocalUi: (listener) => void uiListeners.push(listener),
      onActivity: () => undefined,
      onWake: () => undefined,
      setCapture: (sites, bodyBytes) => void entry.capture.push([[...sites], bodyBytes]),
      onCaptured: (listener) => void capturedListeners.push(listener),
      onExit: (listener) => void listeners.push(listener),
      close: () => {
        entry.closed = true;
        return Promise.resolve();
      },
    };
    return Promise.resolve(router);
  };
  return { started, start };
}

const running: RouterRoute = { host: 'shop.localhost', port: 8000, link: null };
const stopped: RouterRoute = { host: 'blog.localhost', port: null, link: null };

function setup(options: { refuse?: (port: number) => Error | null; routes?: RouterRoute[] } = {}) {
  const fake = fakeStarter(options.refuse);
  const state = { port: 8180, routes: options.routes ?? [running] };
  const router = createSiteRouter({
    start: fake.start,
    port: () => state.port,
    pages: routerPages,
    routes: () => state.routes,
    logger: { warn: () => undefined },
  });
  return { ...fake, state, router };
}

/** Lets the router's promises settle. */
const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('the site router', () => {
  it('starts with the first running site, and sends it every site’s route', async () => {
    const { router, started, state } = setup({ routes: [stopped] });
    router.refresh();
    await settle();
    expect(started).toHaveLength(0);
    expect(router.state()).toEqual({ state: 'stopped', port: 8180 });
    state.routes = [running, stopped];
    router.refresh();
    await settle();
    expect(started.map((s) => s.port)).toEqual([8180]);
    expect(started[0]?.routes.at(-1)).toEqual([running, stopped]);
    expect(router.state()).toEqual({ state: 'listening', port: 8180 });
    // Once listening, it keeps listening when every site stops, and follows the table.
    state.routes = [{ ...running, port: null }];
    router.refresh();
    await settle();
    expect(started).toHaveLength(1);
    expect(started[0]?.routes.at(-1)).toEqual([{ ...running, port: null }]);
  });

  it('gives a site the router’s URL only while it listens, and none on port 80', async () => {
    const { router, state } = setup();
    expect(router.urlFor('shop.localhost')).toBeNull();
    router.refresh();
    await settle();
    expect(router.urlFor('shop.localhost')).toBe('http://shop.localhost:8180');
    // `http://shop.localhost` has no port, which main's isAllowedExternalUrl refuses: the site keeps its direct URL.
    state.port = 80;
    router.refresh();
    await settle();
    expect(router.state()).toEqual({ state: 'listening', port: 80 });
    expect(router.urlFor('shop.localhost')).toBeNull();
  });

  it('says the worker is lost at once when it crashes, or is replaced on a new port, before any restart', async () => {
    const { router, started, state } = setup();
    let lost = 0;
    router.onWorkerLost(() => void (lost += 1));
    router.refresh();
    await settle();

    started[0]!.exit(new Error('boom'));
    expect(lost).toBe(1);
    await vi.advanceTimersByTimeAsync(1_000);
    state.port = 8280;
    router.refresh();
    await settle();

    expect(lost).toBe(2);
  });

  // A site's URL is the router's only while it listens: each change of state is told, so the sites' views follow it
  // (dev run 2026-11-15, SITES-5: a window that loaded a site before the router listened kept its direct URL).
  it('says each time its state changes, and nothing at close', async () => {
    let busy = 0;
    const refused = (port: number) =>
      port === busy
        ? suiteError('IO_ERROR', 'in use', { data: { reason: 'routerPortInUse', port, code: 'EADDRINUSE' } })
        : null;
    const { router, started, state } = setup({ refuse: refused });
    const seen: string[] = [];
    router.onState(() => seen.push(router.state().state));
    router.refresh();
    await settle();
    expect(seen).toEqual(['listening']);
    router.refresh(); // new routes, the same state: nothing to tell
    await settle();
    started[0]!.exit(new Error('boom'));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(seen).toEqual(['listening', 'stopped', 'listening']);
    busy = 8280;
    state.port = 8280;
    router.refresh();
    await settle();
    expect(seen).toEqual(['listening', 'stopped', 'listening', 'stopped', 'portInUse']);
    await router.close();
    expect(seen).toHaveLength(5);
  });

  it('restarts on a new sites.routerPort', async () => {
    const { router, started, state } = setup();
    router.refresh();
    await settle();
    state.port = 8280;
    router.refresh();
    await settle();
    expect(started.map((s) => [s.port, s.closed])).toEqual([
      [8180, true],
      [8280, false],
    ]);
    expect(router.urlFor('shop.localhost')).toBe('http://shop.localhost:8280');
  });

  it('says when the port is taken, and tries again on a new port or when asked', async () => {
    let busy = 8180;
    const refused = (port: number) =>
      port === busy
        ? suiteError('IO_ERROR', 'in use', { data: { reason: 'routerPortInUse', port, code: 'EADDRINUSE' } })
        : null;
    const { router, started, state } = setup({ refuse: refused });
    router.refresh();
    await settle();
    expect(router.state()).toEqual({ state: 'portInUse', port: 8180 });
    expect(router.urlFor('shop.localhost')).toBeNull();
    router.refresh(); // every site event: it doesn't try the same port again by itself
    await settle();
    expect(started).toHaveLength(0);
    busy = 0;
    router.retry();
    await settle();
    expect(router.state()).toEqual({ state: 'listening', port: 8180 });
    busy = 8280;
    state.port = 8280;
    router.refresh();
    await settle();
    expect(router.state()).toEqual({ state: 'portInUse', port: 8280 });
  });

  // Capture (capture and snapshot design §4.2, review of #362): a restarted worker records again, as a crashed one did.
  it('sends the capture sites to every worker it starts, and passes each worker’s batches on', async () => {
    const { router, started } = setup();
    const batches: unknown[] = [];
    router.onCaptured((batch) => batches.push(batch));
    const sites: CaptureSite[] = [{ siteId: 's1', hosts: ['shop.localhost'], mode: 'http' }];
    router.setCapture(sites, 65_536);
    router.refresh();
    await settle();
    expect(started[0]!.capture).toEqual([[sites, 65_536]]);
    started[0]!.captured({ records: [], dropped: { s1: 1 } });

    started[0]!.exit(new Error('boom'));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(started).toHaveLength(2);
    expect(started[1]!.capture).toEqual([[sites, 65_536]]);
    started[1]!.captured({ records: [], dropped: { s1: 2 } });
    router.setCapture([], 65_536);
    expect(started[1]!.capture.at(-1)).toEqual([[], 65_536]);

    expect(batches).toEqual([
      { records: [], dropped: { s1: 1 } },
      { records: [], dropped: { s1: 2 } },
    ]);
  });

  // #886's follow-up: a local web UI goes behind the router, so one alone starts it, as a running site does.
  it('starts for a local web UI with no site running, and gives every worker it starts the UIs', async () => {
    const { router, started } = setup({ routes: [stopped] });
    const events: LocalUiEvent[] = [];
    router.onLocalUi((event) => events.push(event));
    const mailpit: LocalUiRoute = { id: 'native:mailpit-1', port: 8025, target: 51_234 };
    router.setLocalUis([mailpit]);
    await settle();
    expect(started.map((s) => s.port)).toEqual([8180]);
    expect(started[0]?.localUis).toEqual([[mailpit]]);
    started[0]?.localUi({ id: mailpit.id, error: 'EADDRINUSE' });
    expect(events).toEqual([{ id: mailpit.id, error: 'EADDRINUSE' }]);
    // A change goes to the running worker; a worker started after a crash gets the UIs too.
    router.setLocalUis([]);
    router.setLocalUis([mailpit]);
    expect(started[0]?.localUis).toEqual([[mailpit], [], [mailpit]]);
    started[0]?.exit(new Error('crashed'));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(started.map((s) => s.port)).toEqual([8180, 8180]);
    expect(started[1]?.localUis).toEqual([[mailpit]]);
  });

  it('restarts after a crash with a growing delay, and gives up after five in two minutes', async () => {
    const { router, started } = setup();
    router.refresh();
    await settle();
    const delays = [1000, 2000, 4000, 8000];
    for (const [n, delay] of delays.entries()) {
      started[n]!.exit(new Error('boom'));
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(started, `restart ${n + 1} too early`).toHaveLength(n + 1);
      await vi.advanceTimersByTimeAsync(1);
      expect(started, `restart ${n + 1}`).toHaveLength(n + 2);
      expect(router.state().state).toBe('listening');
    }
    started[4]!.exit(new Error('boom'));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(started).toHaveLength(5);
    expect(router.state()).toEqual({ state: 'failed', port: 8180 });
    expect(router.urlFor('shop.localhost')).toBeNull();
    router.retry();
    await settle();
    expect(router.state().state).toBe('listening');
  });

  it('closes the router at core close, and never restarts it after', async () => {
    const { router, started } = setup();
    router.refresh();
    await settle();
    await router.close();
    expect(started[0]?.closed).toBe(true);
    router.refresh();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(started).toHaveLength(1);
    expect(router.state().state).toBe('stopped');
  });

  it('words its pages with the brand, offering a link only where one helps', () => {
    const pages: RouterPages = routerPages();
    expect(pages.unknown.linkText).toBeUndefined();
    for (const page of [pages.unknown, pages.stopped, pages.unreachable]) {
      expect(page.title).toMatch(/\S/);
      expect(`${page.title}${page.body}`).not.toMatch(/\{(?:brand|applet\.)/);
    }
    expect(pages.stopped.linkText).toMatch(/\S/);
  });
});

describe('the route table', () => {
  function sites() {
    const store = createMemoryStore();
    const project = store.projects.insert({
      rootPath: '/code/shop',
      data: {
        name: 'Shop',
        color: null,
        environments: [],
        detected: {
          laravel: true,
          phpConstraint: null,
          nodeEngines: null,
          gitRemote: null,
          defaultBranch: null,
          envDatabase: null,
        },
        lastGoodFile: null,
      },
    });
    const site = (record: Partial<SiteRecord>) =>
      store.sites.insert({
        name: 'shop',
        slug: 'shop',
        rootPath: '/code/shop',
        projectId: project.id,
        environmentKey: null,
        phpSetting: '',
        processes: {},
        branch: null,
        ...record,
      });
    return { store, site, projectId: project.id };
  }

  const branch = (mainSiteId: string, slug = 'feature-x') => ({
    name: slug,
    slug,
    ref: `refs/heads/${slug}`,
    head: { sha: 'a'.repeat(40), subject: 'x', fetchedAt: null },
    mainSiteId,
    worktreePath: `/code/shop.worktrees/${slug}`,
    database: null,
    run: null,
  });

  it('routes each site by its host to its served port, a stopped one to none, a branch under its main site', () => {
    const { store, site } = sites();
    const main = site({ environmentKey: 'local' });
    const feature = site({
      name: 'feature-x',
      slug: 'feature-x-shop',
      rootPath: '/w/feature-x',
      environmentKey: 'local',
    });
    store.sites.update(feature.id, { branch: branch(main.id) });
    const loose = site({ name: 'blog', slug: 'blog', rootPath: '/code/blog', projectId: null });
    const ports: Record<string, number | null> = { [main.id]: 8000, [feature.id]: null, [loose.id]: 8002 };
    const routes = Object.fromEntries(
      siteRoutes(store, (siteId) => ports[siteId] ?? null).map((r) => [r.host, r]),
    );
    expect(Object.keys(routes).sort()).toEqual([
      'blog.localhost',
      'feature-x.shop.localhost',
      'shop.localhost',
    ]);
    expect(routes['shop.localhost']?.port).toBe(8000);
    expect(routes['feature-x.shop.localhost']?.port).toBeNull();
    expect(routes['blog.localhost']?.port).toBe(8002);
    // Its page opens the Project environment's site; a site without a Project gets no link.
    expect(routes['shop.localhost']?.link).toMatch(/\/sites\/openSite\?project=Shop&env=local$/);
    expect(routes['blog.localhost']?.link).toBeNull();
    // A branch site's page opens the branch site itself, which its environment's link doesn't name (02 §5.bb).
    const branchLink = parseDeepLink(routes['feature-x.shop.localhost']?.link ?? '', brand.executableName);
    expect(branchLink).toMatchObject({ project: 'Shop', env: 'local', payload: { siteId: feature.id } });
  });

  it("opens the tab a link asks for, on a main site and a branch site's own view", () => {
    const { store, site } = sites();
    const main = site({ environmentKey: 'local' });
    const feature = site({
      name: 'feature-x',
      slug: 'feature-x-shop',
      rootPath: '/w/feature-x',
      environmentKey: 'local',
    });
    store.sites.update(feature.id, { branch: branch(main.id) });
    const payload = (record: SiteRecord | null) =>
      parseDeepLink(record ? (openSiteLink(record, store, 'logs') ?? '') : '', brand.executableName).payload;
    expect(payload(store.sites.get(main.id))).toEqual({ tab: 'logs' });
    expect(payload(store.sites.get(feature.id))).toEqual({ siteId: feature.id, tab: 'logs' });
  });

  it('puts a branch that is its own main site under its Project’s name, as its plan did', () => {
    const { store, site } = sites();
    const feature = site({ name: 'feature-x', slug: 'feature-x-shop', rootPath: '/w/feature-x' });
    store.sites.update(feature.id, { branch: branch(feature.id) });
    expect(siteRoutes(store, () => 8001).map((r) => r.host)).toEqual(['feature-x.shop.localhost']);
  });
});
