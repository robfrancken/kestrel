import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  BROWSERS_MAX,
  CAPTURE_LIMITS,
  EVIDENCE_PER_SESSION_MAX,
  EVIDENCE_TOTAL_MAX_BYTES,
  type BrowserChangeSchema,
  type EgressSource,
  type MainCaptureSchema,
} from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';
import { afterEach, describe, expect, it } from 'vitest';
import type { z } from 'zod';

import { createBrowsers, type BrowserDeps, type ReviewProxy } from '../browser/service';
import { createTestedAs } from '../tested-as';
import { base64, fixture } from '../evidence/__tests__/images';
import { captureRow, harness, projectData, sha, shop, type Harness } from './fakes';

// Review Phase 3 plan §3.1 (PR 8, REVIEW-18): the review window's core side, with a fake main, proxy and gate. Opening
// builds the window's lists from the session's target (and the hosts remembered for the repository), adds the window
// to the proxy and its hosts to the gate, then asks main. Only the window that opened it drives it. Captures are
// redacted, capped and kept per step with their screenshot; the overlay's image is sniffed and never stored.

const origin = (id: string): OriginPort => ({ id, windowId: `w-${id}` });
const signal = new AbortController().signal;
const app = origin('app');
const other = origin('other');

interface World {
  h: Harness;
  browsers: ReturnType<typeof createBrowsers>;
  main: {
    calls: { method: string; params: Record<string, unknown> }[];
    capture: z.infer<typeof MainCaptureSchema>;
  };
  proxy: {
    opened: string[];
    closed: string[];
    updated: [string, readonly string[]][];
    stopped: number;
    /** What the core gave the proxy to call with a refusal. */
    blocked: (windowId: string, target: { host: string; port: number }) => void;
  };
  rules: Map<string, { host: string; port: number }[]>;
  emitted: { origin: OriginPort; change: z.infer<typeof BrowserChangeSchema> }[];
  /** What `sites` answers per site id, and the ids the window asked it. */
  served: Record<string, string | null>;
  asked: string[];
  /** The Project the pull request runs in, with its environment `local`. */
  projectId: string;
  /** §3.6: the logins the window asked `sites` for, `<siteId>:<personaId>`, and the personas it signed in as. */
  logins: string[];
  testedAs: ReturnType<typeof createTestedAs>;
}

const PERSONAS = [
  { id: 'admin', label: 'Admin', detail: 'Every permission' },
  { id: 'customer', label: 'Customer' },
];

const windowOf = (owner: EgressSource): string => (owner.kind === 'reviewWindow' ? owner.id : '');

/** Lets the closes the core started on its own finish. */
const settled = () => new Promise<void>((resolve) => setImmediate(resolve));

let roots: string[] = [];
afterEach(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
  roots = [];
});

function world(options: { openFails?: Error } = {}): World {
  const root = mkdtempSync(path.join(tmpdir(), 'suite-review-browser-'));
  roots.push(root);
  const h = harness(undefined, path.join(root, 'review', 'evidence'));
  const main: World['main'] = {
    calls: [],
    capture: {
      png: base64(fixture('phone.png')),
      url: 'https://shop.test/orders?token=s3cret',
      title: 'Orders',
      console: [
        { level: 'error', text: 'Bearer abc.def-123_456 refused', source: null, at: '2026-10-28T10:00:00Z' },
      ],
      network: [],
      dropped: { console: 0, network: 0 },
    },
  };
  const call = (method: string) => (params: object) => {
    main.calls.push({ method, params: { ...params } });
    return Promise.resolve(null);
  };
  const { openFails } = options;
  const proxyState: World['proxy'] = {
    opened: [],
    closed: [],
    updated: [],
    stopped: 0,
    blocked: () => undefined,
  };
  const proxy: ReviewProxy = {
    port: 54_321,
    open: (window) => void proxyState.opened.push(window.id),
    update: (id, loopback) => void proxyState.updated.push([id, loopback]),
    close: (id) => void proxyState.closed.push(id),
    stop: () => {
      proxyState.stopped++;
      return Promise.resolve();
    },
  };
  const rules = new Map<string, { host: string; port: number }[]>();
  const emitted: World['emitted'] = [];
  const served: World['served'] = {};
  const asked: string[] = [];
  const logins: string[] = [];
  const testedAs = createTestedAs();
  const deps: BrowserDeps = {
    store: h.store,
    session: (sessionId) => h.service.sessions.live(sessionId),
    evidence: h.service.evidence,
    main: {
      open: openFails === undefined ? call('open') : () => Promise.reject(openFails),
      navigate: call('navigate'),
      allow: call('allow'),
      overlay: call('overlay'),
      close: call('close'),
      capture: (params) => {
        main.calls.push({ method: 'capture', params });
        return Promise.resolve(main.capture);
      },
      sync: call('sync'),
    },
    startProxy: (blocked) => {
      proxyState.blocked = blocked;
      return Promise.resolve(proxy);
    },
    siteUrl: (siteId) => {
      asked.push(siteId);
      return Promise.resolve(served[siteId] ?? null);
    },
    personas: (siteId) => Promise.resolve(siteId in served ? PERSONAS : null),
    login: ({ siteId, personaId }) => {
      logins.push(`${siteId}:${personaId}`);
      const at = served[siteId];
      return Promise.resolve(
        at == null ? null : `${new URL(at).origin}/dev/login/${personaId}?signature=s3cret`,
      );
    },
    testedAs,
    gate: {
      allowFor: (owner, list) =>
        void rules.set(
          windowOf(owner),
          list.map(({ host, port }) => ({ host, port: port! })),
        ),
      revokeOwner: (owner) => void rules.delete(windowOf(owner)),
    },
    emit: (to, change) => void emitted.push({ origin: to, change }),
    newId: (() => {
      let n = 0;
      return () => `id-${++n}`;
    })(),
    now: () => h.clock.now,
  };
  const browsers = createBrowsers(deps);
  h.service.sessions.onChanged((sessionId) => browsers.sessionChanged(sessionId));
  const projectId = h.store.projects.insert({ rootPath: '/work/shop', data: projectData() }).id;
  return { h, browsers, main, proxy: proxyState, rules, emitted, served, asked, projectId, logins, testedAs };
}

async function sessionAt(
  w: World,
  url: string | null,
  where: { projectId?: string; environmentKey?: string } = {},
) {
  const session = await w.h.service.sessions.start(
    { repository: shop, number: 128, checklist: { kind: 'builtIn' }, ...where },
    w.h.signal,
  );
  if (url !== null) w.h.service.sessions.update(session.id, { target: { kind: 'url', url } });
  return session;
}

describe('opening a review window', () => {
  it('reaches the loopback target alone, adds the window to the proxy, and asks main', async () => {
    const w = world();
    const session = await sessionAt(w, 'http://shop.localhost:8180/orders?token=s3cret');

    const browser = await w.browsers.open({ sessionId: session.id }, app, signal);

    expect(browser).toEqual({
      id: 'id-1',
      sessionId: session.id,
      url: 'http://shop.localhost:8180/orders?token=…',
      loopback: ['shop.localhost:8180'],
      hosts: [],
      blocked: [],
      overlay: false,
    });
    expect(w.proxy.opened).toEqual(['id-1']);
    expect(w.rules.get('id-1')).toEqual([]);
    const open = w.main.calls[0]!;
    expect(open).toMatchObject({
      method: 'open',
      params: {
        browserId: 'id-1',
        ownerWindowId: 'w-app',
        title: 'acme/shop #128',
        url: 'http://shop.localhost:8180/orders?token=s3cret',
        loopback: ['shop.localhost:8180'],
        hosts: [],
        proxy: { port: 54_321, username: expect.stringMatching(/^[A-Za-z0-9_-]{1,64}$/) as string },
      },
    });
    expect((open.params['proxy'] as { password: string }).password).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // Opening it again from the same window answers the one that is open.
    expect((await w.browsers.open({ sessionId: session.id }, app, signal)).id).toBe('id-1');
  });

  it('allows an https target’s host for the window, with the hosts remembered for the repository', async () => {
    const w = world();
    w.h.store.reviewBrowseHosts.add(
      shop,
      { host: 'cdn.acme.example', port: 443 },
      '2026-10-28T09:00:00.000Z',
    );
    const session = await sessionAt(w, 'https://staging.acme.example/');
    const browser = await w.browsers.open({ sessionId: session.id }, app, signal);
    expect(browser).toMatchObject({
      loopback: [],
      hosts: [
        { host: 'staging.acme.example', port: 443 },
        { host: 'cdn.acme.example', port: 443 },
      ],
    });
    expect(w.rules.get(browser.id)).toEqual(browser.hosts);
  });

  it('opens a .test target, the sites router’s, as one of the window’s loopback origins (security review of #371)', async () => {
    const w = world();
    const session = await sessionAt(w, 'https://shop.test/');
    const browser = await w.browsers.open({ sessionId: session.id }, app, signal);
    expect(browser).toMatchObject({ loopback: ['shop.test:443'], hosts: [] });
    expect(w.rules.get(browser.id) ?? []).toEqual([]);
  });

  it('refuses a session with nowhere to test, plain http off this machine, and past BROWSERS_MAX', async () => {
    const w = world();
    await expect(
      w.browsers.open({ sessionId: (await sessionAt(w, null)).id }, app, signal),
    ).rejects.toMatchObject({
      data: { reason: 'noTarget' },
    });
    const w2 = world();
    await expect(
      w2.browsers.open({ sessionId: (await sessionAt(w2, 'http://staging.acme.example/')).id }, app, signal),
    ).rejects.toMatchObject({
      data: { reason: 'notCovered', host: 'staging.acme.example' },
    });
    const w3 = world();
    for (let n = 0; n < BROWSERS_MAX; n++) {
      w3.h.github.pullRequests.push({ ...w3.h.github.pullRequests[0]!, number: 200 + n });
      const each = await w3.h.service.sessions.start(
        { repository: shop, number: 200 + n, checklist: { kind: 'builtIn' } },
        w3.h.signal,
      );
      w3.h.service.sessions.update(each.id, { target: { kind: 'url', url: 'http://shop.localhost:8180/' } });
      await w3.browsers.open({ sessionId: each.id }, origin(`o${n}`), signal);
    }
    const session = await sessionAt(w3, 'http://shop.localhost:8180/');
    await expect(w3.browsers.open({ sessionId: session.id }, app, signal)).rejects.toMatchObject({
      data: { reason: 'tooMany' },
    });
  });

  // Security review of #365.
  it('opens one window per session, whichever app window asks (§3.1.1)', async () => {
    const w = world();
    const session = await sessionAt(w, 'http://shop.localhost:8180/');
    const first = await w.browsers.open({ sessionId: session.id }, app, signal);
    expect((await w.browsers.open({ sessionId: session.id }, app, signal)).id).toBe(first.id);
    await expect(w.browsers.open({ sessionId: session.id }, other, signal)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'tooMany' },
    });
    expect(w.main.calls.filter((c) => c.method === 'open')).toHaveLength(1);
  });

  it('never opens on a link-local, metadata or unspecified address, and registers no rule', async () => {
    for (const url of [
      'https://169.254.169.254/latest/meta-data/',
      'https://0.0.0.0:8443/',
      'https://[fd00:ec2::254]/',
      'https://[::ffff:169.254.169.254]/',
      'http://[::]:8080/',
    ]) {
      const w = world();
      await expect(
        w.browsers.open({ sessionId: (await sessionAt(w, url)).id }, app, signal),
        url,
      ).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        data: { reason: 'notCovered' },
      });
      expect(w.main.calls).toEqual([]);
      expect(w.rules.size).toBe(0);
      expect(w.proxy.opened).toEqual([]);
    }
  });

  it('wraps main’s refusal to open, and leaves no window, rule or proxy entry behind', async () => {
    const w = world({ openFails: new Error('proxy password pw-123 refused') });
    const session = await sessionAt(w, 'https://staging.acme.example/');
    const refused = await w.browsers
      .open({ sessionId: session.id }, app, signal)
      .catch((error: unknown) => error);
    expect(refused).toMatchObject({ code: 'IO_ERROR' });
    expect(JSON.stringify(refused)).not.toContain('pw-123');
    expect(w.browsers.list(app)).toEqual([]);
    expect(w.rules.size).toBe(0);
    expect(w.proxy.closed).toEqual(['id-1']);
  });
});

/**
 * A site in the store, serving at `url` (or not, for null): a branch site of `branch`, or a main site for null, in the
 * world's Project and its `local` environment unless `where` says otherwise.
 */
function siteOf(
  w: World,
  id: string,
  branch: string | null,
  url: string | null,
  where: { projectId?: string | null; environmentKey?: string | null } = {},
): string {
  const site = w.h.store.sites.insert({
    name: `shop · ${branch ?? 'main'}`,
    slug: id,
    rootPath: `/work/${id}`,
    projectId: where.projectId === undefined ? w.projectId : where.projectId,
    environmentKey: where.environmentKey === undefined ? 'local' : where.environmentKey,
    phpSetting: '',
    processes: {},
    branch:
      branch === null
        ? null
        : {
            name: branch,
            slug: branch,
            ref: branch,
            head: { sha: sha('a'), subject: 'Work', fetchedAt: null },
            mainSiteId: 'main',
            worktreePath: `/work/${id}`,
            database: null,
            run: null,
          },
  });
  w.served[site.id] = url;
  return site.id;
}

async function sessionAtSite(
  w: World,
  branch: string,
  siteId: string | null,
  where: { projectId?: string; environmentKey?: string } = {
    projectId: w.projectId,
    environmentKey: 'local',
  },
) {
  const session = await sessionAt(w, null, where);
  w.h.service.sessions.update(session.id, { target: { kind: 'site', branch, siteId } });
  return session;
}

describe('opening a review window on a branch site', () => {
  it('opens a serving branch site at the URL sites gives, as the window’s one loopback origin', async () => {
    const w = world();
    const siteId = siteOf(w, 'feature', 'pr-128', 'http://pr-128.shop.localhost:8180');
    const session = await sessionAtSite(w, 'pr-128', siteId);

    const browser = await w.browsers.open({ sessionId: session.id }, app, signal);

    expect(w.asked).toEqual([siteId]);
    expect(browser).toMatchObject({
      url: 'http://pr-128.shop.localhost:8180/',
      loopback: ['pr-128.shop.localhost:8180'],
      hosts: [],
    });
    expect(w.rules.get(browser.id)).toEqual([]);
    expect(w.main.calls[0]).toMatchObject({
      method: 'open',
      params: {
        url: 'http://pr-128.shop.localhost:8180/',
        loopback: ['pr-128.shop.localhost:8180'],
        hosts: [],
      },
    });
  });

  it('refuses a branch site that isn’t set up or doesn’t serve, and opens nothing', async () => {
    const w = world();
    const notYet = await sessionAtSite(w, 'pr-128', null);
    await expect(w.browsers.open({ sessionId: notYet.id }, app, signal)).rejects.toMatchObject({
      data: { reason: 'noTarget' },
    });
    const stopped = await sessionAtSite(w, 'pr-128', siteOf(w, 'stopped', 'pr-128', null));
    await expect(w.browsers.open({ sessionId: stopped.id }, app, signal)).rejects.toMatchObject({
      data: { reason: 'noTarget' },
    });
    expect(w.main.calls).toEqual([]);
    expect(w.proxy.opened).toEqual([]);
  });

  it('never opens a site that isn’t the session’s branch: another branch’s, a main site or an unknown one', async () => {
    const w = world();
    w.served['gone'] = 'http://gone.shop.localhost:8180';
    const sites = [
      siteOf(w, 'other', 'pr-7', 'http://pr-7.shop.localhost:8180'),
      siteOf(w, 'main', null, 'http://shop.localhost:8180'),
      'gone',
    ];
    for (const siteId of sites) {
      const session = await sessionAtSite(w, 'pr-128', siteId);
      await expect(w.browsers.open({ sessionId: session.id }, app, signal)).rejects.toMatchObject({
        data: { reason: 'noTarget' },
      });
    }
    expect(w.asked).toEqual([]);
    expect(w.main.calls).toEqual([]);
  });

  it('never opens a branch site but the pull request’s own, pr-<number> (security review of #585)', async () => {
    const w = world();
    const siteId = siteOf(w, 'feature', 'feature', 'http://feature.shop.localhost:8180');
    const session = await sessionAtSite(w, 'feature', siteId);
    await expect(w.browsers.open({ sessionId: session.id }, app, signal)).rejects.toMatchObject({
      data: { reason: 'noTarget' },
    });
    expect(w.asked).toEqual([]);
  });

  it('never opens a branch site outside the session’s Project and environment (security review of #585)', async () => {
    const w = world();
    const elsewhere = w.h.store.projects.insert({ rootPath: '/work/other', data: projectData() }).id;
    const sites = [
      siteOf(w, 'other-project', 'pr-128', 'http://a.shop.localhost:8180', { projectId: elsewhere }),
      siteOf(w, 'other-env', 'pr-128', 'http://b.shop.localhost:8180', { environmentKey: 'staging' }),
    ];
    for (const siteId of sites) {
      const session = await sessionAtSite(w, 'pr-128', siteId);
      await expect(w.browsers.open({ sessionId: session.id }, app, signal)).rejects.toMatchObject({
        data: { reason: 'noTarget' },
      });
    }
    // A session with no Project has no branch site of its own.
    const site = siteOf(w, 'feature', 'pr-128', 'http://pr-128.shop.localhost:8180');
    const restarted = await w.h.service.sessions.start(
      { repository: shop, number: 128, checklist: { kind: 'builtIn' }, restart: true },
      w.h.signal,
    );
    w.h.service.sessions.update(restarted.id, { target: { kind: 'site', branch: 'pr-128', siteId: site } });
    await expect(w.browsers.open({ sessionId: restarted.id }, app, signal)).rejects.toMatchObject({
      data: { reason: 'noTarget' },
    });
    expect(w.asked).toEqual([]);
  });

  it('judges the URL sites gives as it judges a typed one: never a metadata address or plain http off this machine', async () => {
    const w = world();
    const sites = [
      siteOf(w, 'meta', 'pr-128', 'http://169.254.169.254'),
      siteOf(w, 'lan', 'pr-128', 'http://10.0.0.5:8000'),
    ];
    for (const siteId of sites) {
      const session = await sessionAtSite(w, 'pr-128', siteId);
      await expect(w.browsers.open({ sessionId: session.id }, app, signal)).rejects.toMatchObject({
        data: { reason: 'notCovered' },
      });
    }
    expect(w.main.calls).toEqual([]);
  });
});

describe('personas and the base beside the branch (§3.6)', () => {
  const BRANCH = 'http://pr-128.shop.localhost:8180';
  const BASE = 'http://pr-128-base.shop.localhost:8180';

  it('lists the target site’s personas, and none for a URL target or a site not run yet', async () => {
    const w = world();
    const siteId = siteOf(w, 'feature', 'pr-128', BRANCH);
    expect(await w.browsers.personas((await sessionAtSite(w, 'pr-128', siteId)).id)).toEqual(PERSONAS);
    expect(await w.browsers.personas((await sessionAtSite(w, 'pr-128', null)).id)).toEqual([]);
    expect(await w.browsers.personas((await sessionAt(w, `${BRANCH}/`)).id)).toEqual([]);
  });

  it('signs in as a persona: main alone gets the login URL, and the window says who it is', async () => {
    const w = world();
    const siteId = siteOf(w, 'feature', 'pr-128', BRANCH);
    const session = await sessionAtSite(w, 'pr-128', siteId);
    const plain = await w.browsers.open({ sessionId: session.id }, app, signal);
    const admin = await w.browsers.open({ sessionId: session.id, persona: 'admin' }, app, signal);

    expect(admin.id).not.toBe(plain.id);
    expect(admin).toMatchObject({ persona: { id: 'admin', label: 'Admin' }, url: `${BRANCH}/` });
    expect(JSON.stringify(admin)).not.toContain('s3cret');
    expect(w.main.calls.at(-1)).toMatchObject({
      method: 'open',
      params: { title: 'acme/shop #128 · Admin', url: `${BRANCH}/dev/login/admin?signature=s3cret` },
    });
    expect(w.testedAs.labels(session.id)).toEqual(['Admin']);
    // One window per persona: opening it again answers it, and signs in no second time.
    expect((await w.browsers.open({ sessionId: session.id, persona: 'admin' }, app, signal)).id).toBe(
      admin.id,
    );
    expect(w.logins).toEqual([`${siteId}:admin`]);
    // What main reports from the window is elided before it reaches the renderer.
    w.browsers.changed({
      browserId: admin.id,
      reason: 'navigated',
      url: `${BRANCH}/dev/login/admin?signature=s3cret`,
    });
    expect(JSON.stringify(w.emitted)).not.toContain('s3cret');
  });

  it('refuses a persona the site doesn’t list, or any persona on a URL target, before anything runs', async () => {
    const w = world();
    const site = await sessionAtSite(w, 'pr-128', siteOf(w, 'feature', 'pr-128', BRANCH));
    await expect(w.browsers.open({ sessionId: site.id, persona: 'root' }, app, signal)).rejects.toMatchObject(
      {
        code: 'INVALID_INPUT',
        data: { reason: 'noPersona' },
      },
    );
    const url = await sessionAt(w, `${BRANCH}/`);
    await expect(w.browsers.open({ sessionId: url.id, persona: 'admin' }, app, signal)).rejects.toMatchObject(
      {
        data: { reason: 'noPersona' },
      },
    );
    expect(w.logins).toEqual([]);
    expect(w.main.calls).toEqual([]);
  });

  it('refuses a login URL on another origin than the site’s', async () => {
    const w = world();
    const siteId = siteOf(w, 'feature', 'pr-128', BRANCH);
    const session = await sessionAtSite(w, 'pr-128', siteId);
    const open = w.browsers.open({ sessionId: session.id, persona: 'admin' }, app, signal);
    // The site moved between the target's URL and the login.
    w.served[siteId] = 'http://elsewhere.localhost:8180';
    await expect(open).rejects.toMatchObject({ code: 'TOOL_FAILED', data: { failure: 'otherOrigin' } });
    expect(w.main.calls).toEqual([]);
  });

  it('opens the base site beside the branch, each loopback origin reachable, as a persona on both', async () => {
    const w = world();
    const session = await sessionAtSite(w, 'pr-128', siteOf(w, 'feature', 'pr-128', BRANCH));
    const baseId = siteOf(w, 'base', 'pr-128-base', BASE);

    const both = await w.browsers.open(
      { sessionId: session.id, persona: 'admin', baseSiteId: baseId },
      app,
      signal,
    );

    expect(both).toMatchObject({
      loopback: ['pr-128.shop.localhost:8180', 'pr-128-base.shop.localhost:8180'],
      base: { siteId: baseId, url: `${BASE}/` },
      persona: { id: 'admin' },
    });
    expect(w.main.calls.at(-1)).toMatchObject({
      method: 'open',
      params: {
        title: 'acme/shop #128 · Admin · base and branch',
        url: `${BRANCH}/dev/login/admin?signature=s3cret`,
        base: { url: `${BASE}/dev/login/admin?signature=s3cret` },
        loopback: ['pr-128.shop.localhost:8180', 'pr-128-base.shop.localhost:8180'],
      },
    });
  });

  it('never opens a base that isn’t the session’s pr-<n>-base run in its Project, or doesn’t serve', async () => {
    const w = world();
    const elsewhere = w.h.store.projects.insert({ rootPath: '/work/other', data: projectData() }).id;
    const session = await sessionAtSite(w, 'pr-128', siteOf(w, 'feature', 'pr-128', BRANCH));
    for (const baseSiteId of [
      siteOf(w, 'main', null, 'http://shop.localhost:8180'),
      siteOf(w, 'other', 'pr-7-base', 'http://pr-7-base.shop.localhost:8180'),
      siteOf(w, 'far', 'pr-128-base', BASE, { projectId: elsewhere }),
      siteOf(w, 'stopped', 'pr-128-base', null),
      siteOf(w, 'lan', 'pr-128-base', 'http://10.0.0.5:8000'),
      'unknown',
    ])
      await expect(w.browsers.open({ sessionId: session.id, baseSiteId }, app, signal)).rejects.toMatchObject(
        {
          data: { reason: 'noBase' },
        },
      );
    const url = await sessionAt(w, `${BRANCH}/`);
    await expect(
      w.browsers.open({ sessionId: url.id, baseSiteId: siteOf(w, 'base', 'pr-128-base', BASE) }, app, signal),
    ).rejects.toMatchObject({ data: { reason: 'noBase' } });
    expect(w.main.calls).toEqual([]);
  });

  it('syncs a side-by-side window either way through main, and follows each view’s navigation', async () => {
    const w = world();
    const session = await sessionAtSite(w, 'pr-128', siteOf(w, 'feature', 'pr-128', BRANCH));
    const baseId = siteOf(w, 'base', 'pr-128-base', BASE);
    const plain = await w.browsers.open({ sessionId: session.id }, app, signal);
    const both = await w.browsers.open({ sessionId: session.id, baseSiteId: baseId }, app, signal);
    // Side by side is a window of its own beside the plain one.
    expect(both.id).not.toBe(plain.id);
    expect((await w.browsers.open({ sessionId: session.id, baseSiteId: baseId }, app, signal)).id).toBe(
      both.id,
    );
    await w.browsers.sync({ browserId: both.id, from: 'branch' }, app);
    expect(w.main.calls.at(-1)).toEqual({ method: 'sync', params: { browserId: both.id, from: 'branch' } });
    w.browsers.changed({
      browserId: both.id,
      reason: 'navigated',
      url: `${BASE}/orders?page=2`,
      side: 'base',
    });
    w.browsers.changed({ browserId: both.id, reason: 'navigated', url: `${BRANCH}/cart`, side: 'branch' });
    expect(w.browsers.list(app).find((b) => b.id === both.id)).toMatchObject({
      url: `${BRANCH}/cart`,
      base: { url: `${BASE}/orders?page=…` },
    });
    const one = await w.browsers.open({ sessionId: (await sessionAt(w, `${BRANCH}/`)).id }, app, signal);
    await expect(w.browsers.sync({ browserId: one.id, from: 'base' }, app)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });

  it('captures both views of a side-by-side window, each with its side and its own commit', async () => {
    const w = world();
    const session = await sessionAtSite(w, 'pr-128', siteOf(w, 'feature', 'pr-128', BRANCH));
    const baseId = siteOf(w, 'base', 'pr-128-base', BASE);
    w.h.store.sites.update(baseId, {
      branch: {
        ...w.h.store.sites.get(baseId)!.branch!,
        head: { sha: sha('b'), subject: 'Base', fetchedAt: null },
      },
    });
    const both = await w.browsers.open({ sessionId: session.id, baseSiteId: baseId }, app, signal);
    const stepId = session.steps[0]!.id;

    const taken = await w.browsers.capture({ browserId: both.id, stepId }, app);

    expect(w.main.calls.filter((c) => c.method === 'capture').map((c) => c.params)).toEqual([
      { browserId: both.id, side: 'branch' },
      { browserId: both.id, side: 'base' },
    ]);
    expect(taken.capture).toMatchObject({ side: 'branch', sha: session.testedSha });
    expect(taken.base?.capture).toMatchObject({
      side: 'base',
      sha: sha('b'),
      evidenceId: taken.base?.evidence.id,
    });
    expect(w.h.store.reviewCaptures.summaries(session.id).map((c) => c.side)).toEqual(['branch', 'base']);
  });
});

describe('driving a review window', () => {
  async function opened() {
    const w = world();
    const session = await sessionAt(w, 'http://shop.localhost:8180/');
    const browser = await w.browsers.open({ sessionId: session.id }, app, signal);
    return { w, session, browser };
  }

  it('lets only the window that opened it drive it', async () => {
    const { w, browser } = await opened();
    await expect(w.browsers.navigate({ browserId: browser.id, to: 'reload' }, other)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(w.browsers.list(other)).toEqual([]);
    expect(w.browsers.list(app).map((b) => b.id)).toEqual([browser.id]);
    // A second connection from the same app window (an e2e test's own core client) is another caller: it lists
    // nothing (dev run 2026-11-18, REVIEW-25).
    expect(w.browsers.list({ id: 'app-2', windowId: app.windowId })).toEqual([]);
  });

  it('goes only where the window may, and names the host to allow otherwise', async () => {
    const { w, browser } = await opened();
    await w.browsers.navigate({ browserId: browser.id, to: { url: 'http://shop.localhost:8180/cart' } }, app);
    await w.browsers.navigate({ browserId: browser.id, to: 'back' }, app);
    await expect(
      w.browsers.navigate({ browserId: browser.id, to: { url: 'https://evil.example/' } }, app),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'notCovered', host: 'evil.example' } });
    expect(w.main.calls.filter((c) => c.method === 'navigate').map((c) => c.params['to'])).toEqual([
      { url: 'http://shop.localhost:8180/cart' },
      'back',
    ]);
  });

  it('allows a host for the window or the repository, telling the gate, the proxy and main', async () => {
    const { w, browser } = await opened();
    const allowed = await w.browsers.allow(
      { browserId: browser.id, host: 'cdn.acme.example', port: 443, remember: true },
      app,
    );
    expect(allowed.hosts).toEqual([{ host: 'cdn.acme.example', port: 443 }]);
    expect(w.rules.get(browser.id)).toEqual([{ host: 'cdn.acme.example', port: 443 }]);
    expect(w.browsers.hosts(shop)).toEqual([{ host: 'cdn.acme.example', port: 443 }]);
    const loopback = await w.browsers.allow(
      { browserId: browser.id, host: 'mail.localhost', port: 8025, remember: false },
      app,
    );
    expect(loopback.loopback).toEqual(['shop.localhost:8180', 'mail.localhost:8025']);
    expect(w.proxy.updated.at(-1)).toEqual([browser.id, ['shop.localhost:8180', 'mail.localhost:8025']]);
    expect(w.main.calls.at(-1)).toMatchObject({
      method: 'allow',
      params: { loopback: loopback.loopback, hosts: loopback.hosts },
    });
    w.browsers.forget(shop, { host: 'cdn.acme.example', port: 443 });
    expect(w.browsers.hosts(shop)).toEqual([]);
  });

  it('never forgets the target’s own host for an open window', async () => {
    const w = world();
    w.h.store.reviewBrowseHosts.add(
      shop,
      { host: 'staging.acme.example', port: 443 },
      '2026-10-28T09:00:00.000Z',
    );
    const browser = await w.browsers.open(
      { sessionId: (await sessionAt(w, 'https://staging.acme.example/')).id },
      app,
      signal,
    );
    w.browsers.forget(shop, { host: 'staging.acme.example', port: 443 });
    expect(w.browsers.hosts(shop)).toEqual([]);
    expect(w.browsers.list(app)[0]?.hosts).toEqual([{ host: 'staging.acme.example', port: 443 }]);
    expect(w.rules.get(browser.id)).toEqual([{ host: 'staging.acme.example', port: 443 }]);
  });

  it('refuses a link-local or cloud metadata address, whatever the tester asks', async () => {
    const { w, browser } = await opened();
    for (const host of [
      '169.254.169.254',
      '[fe80::1]',
      '[febf::1]',
      '[fd00:ec2::254]',
      '[fd00:0ec2:0:0:0:0:0:0254]',
      '[::ffff:169.254.169.254]',
      '[::169.254.169.254]',
      '[64:ff9b::169.254.169.254]',
      '[::ffff:0:169.254.169.254]',
      '[2002:a9fe:a9fe::1]',
      '[::]',
      '100.100.100.200',
      '0.0.0.0',
    ])
      await expect(
        w.browsers.allow({ browserId: browser.id, host, port: 80, remember: true }, app),
        host,
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(w.rules.get(browser.id)).toEqual([]);
    // A private address is a staging server on the LAN: the tester may allow it.
    await w.browsers.allow({ browserId: browser.id, host: '10.0.0.5', port: 443, remember: false }, app);
    // An address that only ends like one is another address.
    await w.browsers.allow(
      { browserId: browser.id, host: '[2001:db8::a9fe:a9fe]', port: 443, remember: false },
      app,
    );
    expect(w.rules.get(browser.id)).toEqual([
      { host: '10.0.0.5', port: 443 },
      { host: '[2001:db8::a9fe:a9fe]', port: 443 },
    ]);
    // Loopback stays the window's to reach at the tester's word.
    expect(
      (await w.browsers.allow({ browserId: browser.id, host: '[::1]', port: 8025, remember: false }, app))
        .loopback,
    ).toContain('[::1]:8025');
  });

  it('lists what main says the page was refused, and tells the opening window, with query values elided', async () => {
    const { w, browser } = await opened();
    w.browsers.changed({ browserId: browser.id, reason: 'blocked', host: 'cdn.acme.example', port: 443 });
    w.browsers.changed({ browserId: browser.id, reason: 'blocked', host: 'cdn.acme.example', port: 443 });
    w.browsers.changed({
      browserId: browser.id,
      reason: 'navigated',
      url: 'http://shop.localhost:8180/a?code=1',
    });
    expect(w.browsers.list(app)[0]).toMatchObject({
      url: 'http://shop.localhost:8180/a?code=…',
      blocked: [{ host: 'cdn.acme.example', port: 443, count: 2 }],
    });
    expect(w.emitted.map((e) => [e.origin.id, e.change.reason, e.change.url ?? null])).toEqual([
      ['app', 'blocked', null],
      ['app', 'blocked', null],
      ['app', 'navigated', 'http://shop.localhost:8180/a?code=…'],
    ]);
  });

  it('lists an IPv6 address the proxy refused with its brackets (security review of #586)', async () => {
    const { w, browser } = await opened();
    w.proxy.blocked(browser.id, { host: '::1', port: 8025 });
    w.proxy.blocked(browser.id, { host: 'cdn.acme.example', port: 443 });
    expect(w.browsers.list(app)[0]?.blocked).toEqual([
      { host: 'cdn.acme.example', port: 443, count: 1 },
      { host: '[::1]', port: 8025, count: 1 },
    ]);
  });

  it('closes the window when its session starts over, and tells the window that opened it', async () => {
    const { w, browser } = await opened();
    const restarted = await w.h.service.sessions.start(
      { repository: shop, number: 128, checklist: { kind: 'builtIn' }, restart: true },
      w.h.signal,
    );
    await settled();
    expect(w.browsers.list(app)).toEqual([]);
    expect(w.main.calls.at(-1)).toEqual({ method: 'close', params: { browserId: browser.id } });
    expect(w.proxy.closed).toEqual([browser.id]);
    expect(w.rules.has(browser.id)).toBe(false);
    expect(w.emitted.at(-1)?.change).toEqual({ browserId: browser.id, reason: 'closed' });
    w.h.service.sessions.update(restarted.id, {
      target: { kind: 'url', url: 'http://shop.localhost:8180/' },
    });
    expect((await w.browsers.open({ sessionId: restarted.id }, app, signal)).sessionId).toBe(restarted.id);
  });

  it('closes the window when its session’s target changes, so opening it again goes to the new one', async () => {
    const { w, session, browser } = await opened();
    w.h.service.sessions.update(session.id, { environment: { browser: 'Chromium' } });
    await settled();
    expect(w.browsers.list(app).map((b) => b.id)).toEqual([browser.id]);
    w.h.service.sessions.update(session.id, { target: { kind: 'url', url: 'http://shop.localhost:9000/' } });
    await settled();
    expect(w.browsers.list(app)).toEqual([]);
    expect(w.emitted.at(-1)?.change).toEqual({ browserId: browser.id, reason: 'closed' });
    const again = await w.browsers.open({ sessionId: session.id }, app, signal);
    expect(again).toMatchObject({ url: 'http://shop.localhost:9000/', loopback: ['shop.localhost:9000'] });
  });

  it('forgets a window main says closed even when the rest of the event fails its schema', async () => {
    const { w, browser } = await opened();
    w.browsers.changed({
      browserId: browser.id,
      reason: 'closed',
      url: `https://shop.test/${'x'.repeat(5_000)}`,
    });
    expect(w.browsers.list(app)).toEqual([]);
    expect(w.rules.has(browser.id)).toBe(false);
    expect(w.proxy.closed).toEqual([browser.id]);
    expect(w.emitted.at(-1)?.change).toEqual({ browserId: browser.id, reason: 'closed' });
  });

  it('closes the window, its proxy entry and its rules, and stops the proxy with the last', async () => {
    const { w, browser } = await opened();
    await w.browsers.close(browser.id, app);
    expect(w.main.calls.at(-1)).toEqual({ method: 'close', params: { browserId: browser.id } });
    expect(w.proxy.closed).toEqual([browser.id]);
    expect(w.rules.has(browser.id)).toBe(false);
    expect(w.proxy.stopped).toBe(1);
    expect(w.browsers.list(app)).toEqual([]);
  });

  it('closes the windows of an app window that goes away, and forgets one main says closed', async () => {
    const { w, session, browser } = await opened();
    await w.browsers.releaseOrigin(app);
    expect(w.browsers.list(app)).toEqual([]);
    const again = await w.browsers.open({ sessionId: session.id }, app, signal);
    w.browsers.changed({ browserId: again.id, reason: 'closed' });
    expect(w.browsers.list(app)).toEqual([]);
    expect(w.proxy.closed).toEqual([browser.id, again.id]);
  });
});

describe('capturing a step', () => {
  it('keeps the screenshot as the step’s evidence and the redacted console and network with it', async () => {
    const w = world();
    const session = await sessionAt(w, 'http://shop.localhost:8180/');
    const browser = await w.browsers.open({ sessionId: session.id }, app, signal);
    const stepId = session.steps[0]!.id;
    // Main sends no header but content-type and no cookie; if it ever did, none would be kept.
    w.main.capture = {
      ...w.main.capture,
      cookies: [{ name: 'sid', value: 's3cret-cookie' }],
      network: [
        {
          method: 'GET',
          url: 'https://shop.test/api/orders?sid=s3cret',
          type: 'Fetch',
          status: 200,
          mime: 'application/json',
          bytes: 12,
          ms: 3,
          failed: null,
          blocked: false,
          requestId: null,
          headers: { cookie: 'sid=s3cret-cookie', authorization: 'Bearer s3cret-header' },
        },
      ],
    } as unknown as typeof w.main.capture;

    const { evidence, capture } = await w.browsers.capture({ browserId: browser.id, stepId }, app);

    expect(evidence).toMatchObject({ sessionId: session.id, stepId, mime: 'image/png' });
    expect(capture).toMatchObject({
      sessionId: session.id,
      stepId,
      evidenceId: evidence.id,
      url: 'https://shop.test/orders?token=…',
      counts: { console: 1, errors: 1, requests: 1, failed: 0 },
    });
    const kept = w.h.store.reviewCaptures.get(capture.id)!;
    expect(kept.console[0]?.text).toBe('Bearer [redacted] refused');
    expect(kept.network[0]?.url).toBe('https://shop.test/api/orders?sid=…');
    expect(JSON.stringify(kept)).not.toContain('s3cret');
    expect(JSON.stringify(kept)).not.toMatch(/headers|cookie/);
  });

  it('keeps at most 50 captures per session', async () => {
    const w = world();
    const session = await sessionAt(w, 'http://shop.localhost:8180/');
    const browser = await w.browsers.open({ sessionId: session.id }, app, signal);
    const stepId = session.steps[0]!.id;
    for (let n = 0; n < CAPTURE_LIMITS.perSession; n++)
      w.h.store.reviewCaptures.insert(captureRow(session, stepId));
    await expect(w.browsers.capture({ browserId: browser.id, stepId }, app)).rejects.toMatchObject({
      data: { reason: 'tooMany' },
    });
    // Refused before main captures, which would clear its buffers.
    expect(w.main.calls.some((c) => c.method === 'capture')).toBe(false);
  });

  it('refuses a session with all its screenshots before main captures', async () => {
    const w = world();
    const session = await sessionAt(w, 'http://shop.localhost:8180/');
    const browser = await w.browsers.open({ sessionId: session.id }, app, signal);
    const stepId = session.steps[0]!.id;
    for (let n = 0; n < EVIDENCE_PER_SESSION_MAX; n++)
      w.h.store.reviewEvidence.insert({
        id: `e${n}`,
        sessionId: session.id,
        stepId,
        mime: 'image/png',
        bytes: 1,
        width: 1,
        height: 1,
        sha: session.testedSha,
        sha256: 'e'.repeat(64),
        createdAt: '2026-10-28T10:00:00.000Z',
      });
    await expect(w.browsers.capture({ browserId: browser.id, stepId }, app)).rejects.toMatchObject({
      data: { reason: 'tooMany' },
    });
    expect(w.main.calls.some((c) => c.method === 'capture')).toBe(false);
  });

  it('takes a session’s captures one at a time, so two at once can’t pass its cap', async () => {
    const w = world();
    const session = await sessionAt(w, 'http://shop.localhost:8180/');
    const browser = await w.browsers.open({ sessionId: session.id }, app, signal);
    const stepId = session.steps[0]!.id;
    for (let n = 0; n < CAPTURE_LIMITS.perSession - 1; n++)
      w.h.store.reviewCaptures.insert(captureRow(session, stepId));
    const both = await Promise.allSettled([
      w.browsers.capture({ browserId: browser.id, stepId }, app),
      w.browsers.capture({ browserId: browser.id, stepId }, app),
    ]);
    expect(both.map((settled) => settled.status)).toEqual(['fulfilled', 'rejected']);
    expect(w.main.calls.filter((c) => c.method === 'capture')).toHaveLength(1);
    expect(w.h.store.reviewCaptures.summaries(session.id)).toHaveLength(CAPTURE_LIMITS.perSession);
  });

  it('refuses a step the session doesn’t have before main captures', async () => {
    const w = world();
    const session = await sessionAt(w, 'http://shop.localhost:8180/');
    const browser = await w.browsers.open({ sessionId: session.id }, app, signal);
    await expect(w.browsers.capture({ browserId: browser.id, stepId: 'nope' }, app)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(w.main.calls.some((c) => c.method === 'capture')).toBe(false);
  });

  it('counts captures toward the 2 GiB the screenshots of all sessions share', async () => {
    const w = world();
    const session = await sessionAt(w, 'http://shop.localhost:8180/');
    const browser = await w.browsers.open({ sessionId: session.id }, app, signal);
    const stepId = session.steps[0]!.id;
    w.h.store.reviewCaptures.insert(captureRow(session, stepId, { bytes: EVIDENCE_TOTAL_MAX_BYTES }));
    await expect(
      w.h.service.evidence.add({ sessionId: session.id, stepId, data: base64(fixture('phone.png')) }),
    ).rejects.toMatchObject({ data: { reason: 'storageFull' } });
    await expect(w.browsers.capture({ browserId: browser.id, stepId }, app)).rejects.toMatchObject({
      data: { reason: 'storageFull' },
    });
  });

  it('lists, reads and removes a session’s captures', async () => {
    const w = world();
    const session = await sessionAt(w, 'http://shop.localhost:8180/');
    const browser = await w.browsers.open({ sessionId: session.id }, app, signal);
    const stepId = session.steps[0]!.id;
    const { capture } = await w.browsers.capture({ browserId: browser.id, stepId }, app);

    expect(w.h.service.captures.list(session.id)).toEqual([capture]);
    const read = w.h.service.captures.get(capture.id);
    expect(read).toMatchObject({
      id: capture.id,
      console: [{ text: 'Bearer [redacted] refused' }],
      network: [],
    });
    expect(read).not.toHaveProperty('bytes');
    w.h.service.captures.remove(capture.id);
    expect(w.h.service.captures.list(session.id)).toEqual([]);
    expect(() => w.h.service.captures.get(capture.id)).toThrow(
      expect.objectContaining({ code: 'NOT_FOUND' }),
    );
    expect(() => w.h.service.captures.list('nope')).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
  });
});

describe('the design overlay', () => {
  it('shows a mock-up it sniffed as an image, never an SVG, and turns it off', async () => {
    const w = world();
    const session = await sessionAt(w, 'http://shop.localhost:8180/');
    const browser = await w.browsers.open({ sessionId: session.id }, app, signal);
    const show = {
      browserId: browser.id,
      opacity: 0.5,
      offset: { x: 0, y: 0 },
      follow: true,
      blend: 'normal' as const,
      visible: true,
    };
    await w.browsers.overlay({ ...show, image: base64(fixture('phone.png')) }, app);
    expect(w.main.calls.at(-1)).toMatchObject({
      method: 'overlay',
      params: { mime: 'image/png', opacity: 0.5, blend: 'normal', visible: true },
    });
    // Difference and hidden reach main as they are; hidden, it is still on (it keeps its place).
    await w.browsers.overlay(
      { ...show, blend: 'difference', visible: false, image: base64(fixture('phone.png')) },
      app,
    );
    expect(w.main.calls.at(-1)).toMatchObject({ params: { blend: 'difference', visible: false } });
    expect(w.browsers.list(app)[0]?.overlay).toBe(true);
    await expect(
      w.browsers.overlay({ ...show, image: base64(fixture('drawing-svg.png')) }, app),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'unsupportedImage' } });
    await w.browsers.overlay({ browserId: browser.id, off: true }, app);
    expect(w.browsers.list(app)[0]?.overlay).toBe(false);
  });
});
