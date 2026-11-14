import type { SiteBranch } from '@suite/contracts';
import type { LoopbackRouter, RouterCert, RouterRoute } from '@suite/egress';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createSiteRouter, siteNames, siteRoutes, type SiteRouterDeps } from '#core/applets/sites/router';
import { routerPages } from '#core/applets/sites/router-pages';
import { createMemoryStore } from '#core/store/memory';
import type { SiteRecordDraft, SystemChangeRow } from '#core/store/types';

// HTTPS and `.test` names on the router, the core's side (sites Phase 3 plan §3.2.2, §3.2.3): each site's names, the
// router's HTTPS port and the leaves it serves, sent at every start (a restarted worker included), on every route
// change and once a day; and a site's URL, https on its `.test` name with names and the CA on, https on its
// `.localhost` name with only the CA, and Phase 2's otherwise.

const DAY = 24 * 60 * 60 * 1000;

const draft = (name: string, branch: SiteBranch | null = null): SiteRecordDraft => ({
  name,
  slug: name,
  rootPath: `/projects/${name}`,
  projectId: null,
  environmentKey: null,
  phpSetting: 'auto',
  processes: {},
  branch,
});

const branchOf = (mainSiteId: string): SiteBranch => ({
  name: 'feature/x',
  slug: 'feature-x',
  ref: 'refs/heads/feature/x',
  head: { sha: 'a'.repeat(40), subject: 'x', fetchedAt: null },
  mainSiteId,
  worktreePath: '/projects/shop.worktrees/feature-x',
  database: null,
  run: null,
});

const testNames = (mechanism: SystemChangeRow['mechanism'], names: string[] = []): SystemChangeRow => ({
  kind: 'testNames',
  mechanism,
  steps: [],
  details: { names },
  appliedAt: '2026-10-27T10:00:00.000Z',
});

describe('siteNames', () => {
  const store = createMemoryStore();
  const shop = store.sites.insert(draft('shop'));
  const blog = store.sites.insert(draft('blog'));
  const branch = store.sites.insert({ ...draft('shop-feature-x', branchOf(shop.id)) });

  it('routes only the .localhost name while .test names are off', () => {
    expect(siteNames(shop, store, null)).toEqual({ router: ['shop.localhost'], test: [] });
    expect(siteNames(branch, store, null)).toEqual({ router: ['feature-x.shop.localhost'], test: [] });
  });

  it('adds every .test name, branches too, through a resolver', () => {
    for (const mechanism of ['resolverFile', 'resolvedDropIn'] as const) {
      expect(siteNames(shop, store, testNames(mechanism))).toEqual({
        router: ['shop.localhost', 'shop.test'],
        test: ['shop.test'],
      });
      expect(siteNames(branch, store, testNames(mechanism)).test).toEqual(['feature-x.shop.test']);
    }
  });

  it('adds a main site’s .test name only while the hosts block lists it, and never a branch’s', () => {
    const hosts = testNames('hostsBlock', ['shop.test']);
    expect(siteNames(shop, store, hosts).test).toEqual(['shop.test']);
    expect(siteNames(blog, store, hosts)).toEqual({ router: ['blog.localhost'], test: [] });
    expect(siteNames(branch, store, hosts).test).toEqual([]);
  });

  it('gives the router a route for every name', () => {
    const routes = siteRoutes(store, () => 8000, testNames('resolverFile'));
    expect(routes.map((route) => route.host).sort()).toEqual([
      'blog.localhost',
      'blog.test',
      'feature-x.shop.localhost',
      'feature-x.shop.test',
      'shop.localhost',
      'shop.test',
    ]);
  });
});

interface Started {
  port: number;
  httpsPort: number | null;
  certs: RouterCert[][];
  exit(): void;
  closed: boolean;
}

const leaf = (name: string): RouterCert => ({
  names: [name],
  cert: `cert for ${name}`,
  key: `key for ${name}`,
});
const running: RouterRoute = { host: 'shop.localhost', port: 8000, link: null };

function setup(
  options: { https?: number | null; refuseHttps?: boolean; certs?: () => Promise<RouterCert[]> } = {},
) {
  const started: Started[] = [];
  const state = { https: options.https ?? null, certs: [leaf('shop.test')] };
  const start: SiteRouterDeps['start'] = ({ port, httpsPort }) => {
    const listeners: ((error: Error | null) => void)[] = [];
    const entry: Started = {
      port,
      httpsPort: httpsPort ?? null,
      certs: [],
      exit: () => listeners.forEach((listener) => listener(new Error('crashed'))),
      closed: false,
    };
    started.push(entry);
    const listening = httpsPort === undefined || options.refuseHttps ? null : httpsPort;
    const router: LoopbackRouter = {
      port,
      httpsPort: listening,
      httpsError: httpsPort !== undefined && options.refuseHttps ? 'EADDRINUSE' : null,
      setRoutes: () => undefined,
      setCerts: (certs) => void entry.certs.push([...certs]),
      setShares: () => undefined,
      onShare: () => undefined,
      setLocalUis: () => undefined,
      onLocalUi: () => undefined,
      onActivity: () => undefined,
      onWake: () => undefined,
      setCapture: () => undefined,
      onCaptured: () => undefined,
      onExit: (listener) => void listeners.push(listener),
      close: () => {
        entry.closed = true;
        return Promise.resolve();
      },
    };
    return Promise.resolve(router);
  };
  const router = createSiteRouter({
    start,
    port: () => 8180,
    httpsPort: () => state.https,
    certs: options.certs ?? (() => Promise.resolve(state.certs)),
    pages: routerPages,
    routes: () => [running],
    logger: { warn: () => undefined },
  });
  return { router, started, state };
}

const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('the site router over HTTPS', () => {
  it('gives https on the .test name with names, the CA and port 443', async () => {
    const { router } = setup({ https: 443 });
    router.refresh();
    await settle();

    expect(router.urlFor('shop.localhost', 'shop.test')).toBe('https://shop.test');
    expect(router.urlFor('shop.localhost', null)).toBe('https://shop.localhost');
  });

  it('gives https on the .localhost name with only the CA', async () => {
    const { router } = setup({ https: 8443 });
    router.refresh();
    await settle();

    expect(router.urlFor('shop.localhost', null)).toBe('https://shop.localhost:8443');
    expect(router.urlFor('shop.localhost', 'shop.test')).toBe('https://shop.test:8443');
  });

  it('keeps Phase 2’s URL without the CA, with .test names or not, and when HTTPS can’t listen', async () => {
    const off = setup();
    off.router.refresh();
    await settle();
    expect(off.router.urlFor('shop.localhost', 'shop.test')).toBe('http://shop.localhost:8180');
    expect(off.started[0]?.httpsPort).toBeNull();
    expect(off.started[0]?.certs).toEqual([]);

    const busy = setup({ https: 8443, refuseHttps: true });
    busy.router.refresh();
    await settle();
    expect(busy.router.urlFor('shop.localhost', 'shop.test')).toBe('http://shop.localhost:8180');
  });

  it('sends the leaves at start, on a route change, and to a restarted worker', async () => {
    const { router, started, state } = setup({ https: 8443 });
    router.refresh();
    await settle();
    expect(started[0]?.httpsPort).toBe(8443);
    expect(started[0]?.certs).toEqual([[leaf('shop.test')]]);

    state.certs = [leaf('shop.test'), leaf('blog.test')];
    router.refresh();
    await settle();
    expect(started[0]?.certs.at(-1)).toEqual([leaf('shop.test'), leaf('blog.test')]);

    started[0]?.exit();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(started).toHaveLength(2);
    expect(started[1]?.httpsPort).toBe(8443);
    expect(started[1]?.certs).toEqual([[leaf('shop.test'), leaf('blog.test')]]);
  });

  it('drops leaves that arrive after newer ones', async () => {
    const pending: ((certs: RouterCert[]) => void)[] = [];
    const { router, started } = setup({
      https: 8443,
      certs: () => new Promise((resolve) => pending.push(resolve)),
    });
    router.refresh();
    await settle();
    router.refresh();
    await settle();

    pending[1]?.([leaf('new.test')]);
    await settle();
    pending[0]?.([leaf('old.test')]);
    await settle();

    expect(started[0]?.certs).toEqual([[leaf('new.test')]]);
  });

  it('renews the leaves once a day', async () => {
    const { router, started } = setup({ https: 8443 });
    router.refresh();
    await settle();

    await vi.advanceTimersByTimeAsync(DAY);

    expect(started[0]?.certs).toHaveLength(2);
    await router.close();
    await vi.advanceTimersByTimeAsync(DAY);
    expect(started[0]?.certs).toHaveLength(2);
  });

  it('restarts with HTTPS when the CA is turned on, and without it when turned off', async () => {
    const { router, started, state } = setup();
    router.refresh();
    await settle();

    state.https = 8443;
    router.refresh();
    await settle();
    state.https = null;
    router.refresh();
    await settle();

    expect(started.map((entry) => [entry.httpsPort, entry.closed])).toEqual([
      [null, true],
      [8443, true],
      [null, false],
    ]);
    expect(router.urlFor('shop.localhost', null)).toBe('http://shop.localhost:8180');
  });
});
