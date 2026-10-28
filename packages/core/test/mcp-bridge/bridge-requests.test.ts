import path from 'node:path';

import {
  MCP_BRIDGE_SERVER_LINE_MAX,
  type CapturedMail,
  type CapturedRequestPage,
  type CapturedRequestSummary,
} from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { captureSiteDir } from '#core/capture/php/hook';
import type { AppPart, HttpPart } from '#core/capture/redact';
import { openCaptureStore } from '#core/capture/store';
import type { SiteRecord } from '#core/store/types';
import { agent, project, useBridge, type Agent, type BridgeFixture } from './harness';

// WP 5.18 PR 9 (MCP-8; plan §3.5.2, Q6, Q7): a site's captured requests for coding agents. They are invisible until the
// user turns the source on, scoped to the sites linked to the agent's Project, and read-only. Requests of a share's
// visitors are other people's, so they are left out of both calls. Records were redacted on the way in; `get` cuts
// one to the agent caps and always fits the bridge's 2 MiB line, so it never closes the agent's socket.

// Within the capture store's retention, which a sweep could apply.
const BASE = Date.now() - 3_600_000;
const at = (n: number) => new Date(BASE + n * 1000).toISOString();
let ids = 0;
const nextId = () => `r_0193a8f0c1d27abc8def${String(++ids).padStart(12, '0')}`;

function site(f: BridgeFixture, projectId: string | null, name: string): SiteRecord {
  return f.core.services.store.sites.insert({
    name,
    slug: name,
    rootPath: path.join(f.root, name),
    projectId,
    environmentKey: projectId === null ? null : 'local',
    phpSetting: 'auto',
    processes: {},
    branch: null,
  });
}

function http(n: number, patch: Partial<HttpPart> = {}): HttpPart {
  return {
    via: 'router',
    visitor: null,
    method: 'GET',
    path: `/orders/${n}`,
    query: [],
    startedAt: at(n),
    ms: 3,
    status: 200,
    request: { headers: [['Accept', 'text/html']], body: null },
    response: { headers: [], body: null },
    asset: false,
    bodyTruncated: false,
    ...patch,
  };
}

function app(n: number, patch: Partial<AppPart> = {}): AppPart {
  return {
    method: 'GET',
    path: `/orders/${n}`,
    startedAt: at(n),
    ms: 3,
    status: 200,
    route: null,
    queries: [],
    logs: [],
    exceptions: [],
    mail: [],
    jobs: [],
    truncated: { queries: false, logs: false, exceptions: false, mail: false, jobs: false },
    ...patch,
  };
}

/** Writes records to the site's capture store, as the capture service does once they are redacted. */
function capture(
  f: BridgeFixture,
  owner: SiteRecord,
  entries: { http?: HttpPart; app?: AppPart }[],
  dropped = 0,
): string[] {
  const store = openCaptureStore(captureSiteDir(f.dataDir, owner.id), owner.id);
  try {
    const written = entries.map((entry) => ({ requestId: nextId(), ...entry }));
    store.write(written);
    if (dropped > 0) store.addDropped(dropped);
    return written.map((entry) => entry.requestId);
  } finally {
    store.close();
  }
}

async function setUp(f: BridgeFixture, { requests = true } = {}) {
  await f.app.mcp.setEnabled({ enabled: true });
  if (requests) await f.app.mcp.sources.set({ source: 'requests', enabled: true });
  const shop = await project(f, 'shop');
  const other = await project(f, 'other');
  return { shop, other, inShop: () => agent(f, { root: shop.root }) };
}

const idsOf = (page: CapturedRequestPage) => page.items.map((item) => item.requestId);

/** Every page from the first, following `next`. */
async function allPages(a: Agent, params: { siteId?: string; limit?: number } = {}) {
  const pages: CapturedRequestPage[] = [];
  let cursor: string | undefined;
  do {
    const page = await a.bridge.bridge.requests.list({ ...params, ...(cursor ? { cursor } : {}) });
    pages.push(page);
    cursor = page.next ?? undefined;
  } while (cursor !== undefined && pages.length < 20);
  return pages;
}

const mail = (n: number): CapturedMail => ({
  mailer: 'smtp',
  subject: `Order ${n} shipped`,
  from: ['shop@example.com'],
  to: ['bob@example.com'],
  cc: [],
  bcc: [],
  text: 't'.repeat(60_000),
  html: 'h'.repeat(60_000),
  attachments: [],
});

describe('bridge.requests', () => {
  const f = useBridge();

  it('invisible while the source is off', async () => {
    const { shop, inShop } = await setUp(f, { requests: false });
    const [kept] = capture(f, site(f, shop.id, 'shop'), [{ http: http(1) }]);
    const a = await inShop();
    expect(a.tools).not.toContain('list_requests');
    expect(a.tools).not.toContain('get_request');
    const off = { code: 'INVALID_INPUT', data: { reason: 'sourceOff' } };
    await expect(a.bridge.bridge.requests.list({})).rejects.toMatchObject(off);
    await expect(a.bridge.bridge.requests.get({ requestId: kept! })).rejects.toMatchObject(off);

    await f.app.mcp.sources.set({ source: 'requests', enabled: true });
    expect(idsOf(await a.bridge.bridge.requests.list({}))).toEqual([kept]);
    expect((await inShop()).tools).toEqual(expect.arrayContaining(['list_requests', 'get_request']));

    // Turned off while the agent is connected: the next call is refused.
    await f.app.mcp.sources.set({ source: 'requests', enabled: false });
    await expect(a.bridge.bridge.requests.get({ requestId: kept! })).rejects.toMatchObject(off);
  });

  it("only the Project's sites", async () => {
    const { shop, other, inShop } = await setUp(f);
    const front = site(f, shop.id, 'shop');
    const elsewhere = site(f, other.id, 'other');
    const unlinked = site(f, null, 'loose');
    const [mine] = capture(f, front, [{ http: http(1) }]);
    const [theirs] = capture(f, elsewhere, [{ http: http(2) }]);
    const [loose] = capture(f, unlinked, [{ http: http(3) }]);
    const a = await inShop();

    expect(idsOf(await a.bridge.bridge.requests.list({}))).toEqual([mine]);
    const got = await a.bridge.bridge.requests.get({ requestId: mine! });
    expect(got).toMatchObject({ requestId: mine, siteId: front.id, path: '/orders/1', via: 'router' });

    // Another Project's site, a site in no Project and an unknown id get one answer, which names none of them.
    const errors: unknown[] = [];
    for (const requestId of [theirs!, loose!, nextId()])
      errors.push(await a.bridge.bridge.requests.get({ requestId }).catch((error: unknown) => error));
    for (const siteId of [elsewhere.id, unlinked.id, 'no-such-site'])
      errors.push(await a.bridge.bridge.requests.list({ siteId }).catch((error: unknown) => error));
    expect(errors[0]).toMatchObject({ code: 'NOT_FOUND' });
    for (const error of errors.slice(0, 3))
      expect(error).toMatchObject({
        code: 'NOT_FOUND',
        message: (errors[0] as { message: string }).message,
      });
    expect(errors[3]).toMatchObject({ code: 'NOT_FOUND' });
    for (const error of errors.slice(3))
      expect(error).toMatchObject({
        code: 'NOT_FOUND',
        message: (errors[3] as { message: string }).message,
      });
    for (const error of errors) {
      expect(JSON.stringify(error)).not.toContain(elsewhere.id);
      expect(JSON.stringify(error)).not.toContain(theirs);
    }

    // An agent in no Project has no requests at all.
    const outside = await agent(f, { root: null });
    expect(outside.tools).not.toContain('list_requests');
    await expect(outside.bridge.bridge.requests.list({})).resolves.toEqual({
      items: [],
      next: null,
      dropped: 0,
    });
    await expect(outside.bridge.bridge.requests.get({ requestId: loose! })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });

    // The activity log names the site that was read, never one the agent can't see.
    await a.bridge.bridge.requests.list({ siteId: front.id });
    const activity = await f.app.mcp.activity.list({});
    const of = (tool: string) => activity.filter((entry) => entry.tool === tool);
    expect(of('get_request').map((entry) => [entry.status, entry.target])).toEqual(
      expect.arrayContaining([
        ['ok', 'shop'],
        ['error', null],
      ]),
    );
    expect(of('list_requests')).toContainEqual(expect.objectContaining({ status: 'ok', target: 'shop' }));
    expect(JSON.stringify(activity)).not.toContain('other');
  });

  it("share visitors' records are left out", async () => {
    const { shop, inShop } = await setUp(f);
    const front = site(f, shop.id, 'shop');
    const [own, visitor, appOnly] = capture(f, front, [
      { http: http(1) },
      { http: http(2, { via: 'share', visitor: '192.168.1.20' }) },
      { app: app(3) },
    ]);
    const a = await inShop();

    const listed = await a.bridge.bridge.requests.list({});
    expect(idsOf(listed)).toEqual([appOnly, own]);
    expect(listed.items.every((item: CapturedRequestSummary) => item.via !== 'share')).toBe(true);
    await expect(a.bridge.bridge.requests.get({ requestId: visitor! })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    // A record the app made alone has no HTTP side, and is the site's own.
    expect(await a.bridge.bridge.requests.get({ requestId: appOnly! })).toMatchObject({ via: 'app' });
    // No cursor names a visitor's record, nor when it was made, even on a page of theirs alone (review of #440).
    for (const limit of [1, 2]) {
      const pages = await allPages(a, { limit });
      expect(pages.flatMap(idsOf)).toEqual([appOnly, own]);
      for (const shown of [visitor!, visitor!.slice(2), String(Date.parse(at(2)))])
        expect(JSON.stringify(pages)).not.toContain(shown);
    }
    expect((await a.bridge.bridge.requests.list({ limit: 1 })).next).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  // Review of #440: a token in a path is a secret, wherever the path shows.
  it('a secret-shaped part of a path is redacted, in the list and in get', async () => {
    const { shop, inShop } = await setUp(f);
    const jwt =
      'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U';
    const reset = '3f7a9c2b1e4d5a6b7c8d9e0f1a2b3c4d5e6f7a8b';
    const [login, password, plain] = capture(f, site(f, shop.id, 'shop'), [
      { http: http(1, { path: `/magic-login/${jwt}` }) },
      { http: http(2, { path: `/reset-password/${reset}` }) },
      { http: http(3, { path: '/api/v2/orders/128' }) },
    ]);
    const a = await inShop();
    const paths = new Map(
      (await a.bridge.bridge.requests.list({})).items.map((item) => [item.requestId, item.path]),
    );
    expect(paths.get(login!)).toBe('/magic-login/[redacted]');
    // A token after a secret-looking part redacts the whole run, as redactSecretShapes does everywhere.
    expect(paths.get(password!)).toBe('[redacted]');
    expect(paths.get(plain!)).toBe('/api/v2/orders/128');
    expect((await a.bridge.bridge.requests.get({ requestId: login! })).path).toBe('/magic-login/[redacted]');
    expect((await a.bridge.bridge.requests.get({ requestId: password! })).path).toBe('[redacted]');
  });

  it('paging with cursor', async () => {
    const { shop, other, inShop } = await setUp(f);
    const front = site(f, shop.id, 'shop');
    const admin = site(f, shop.id, 'shop-admin');
    // Newest first: an asset (hidden), a visitor's (left out), then the two sites' own, interleaved.
    const a1 = capture(
      f,
      front,
      [{ http: http(1) }, { http: http(3) }, { http: http(5) }, { http: http(7) }],
      2,
    );
    const [visitor] = capture(f, front, [{ http: http(8, { via: 'share', visitor: 'tunnel' }) }]);
    const b = capture(f, admin, [{ http: http(2) }, { http: http(4, { status: 500 }) }, { http: http(6) }]);
    const [asset] = capture(f, admin, [{ http: http(9, { asset: true, path: '/app.css' }) }]);
    capture(f, site(f, other.id, 'other'), [{ http: http(10) }]);
    const agentInShop = await inShop();
    const newestFirst = [a1[3], b[2], a1[2], b[1], a1[1], b[0], a1[0]];

    const pages = await allPages(agentInShop, { limit: 3 });
    expect(pages.flatMap(idsOf)).toEqual(newestFirst);
    expect(pages.at(-1)?.next).toBeNull();
    for (const page of pages) expect(page.items.length).toBeLessThanOrEqual(3);
    expect(pages.flatMap(idsOf)).not.toContain(visitor);
    expect(pages.flatMap(idsOf)).not.toContain(asset);
    // What the router dropped for the Project's sites.
    expect(pages[0]?.dropped).toBe(2);

    // One site, and only errors.
    expect((await allPages(agentInShop, { siteId: admin.id, limit: 2 })).flatMap(idsOf)).toEqual([
      b[2],
      b[1],
      b[0],
    ]);
    expect(idsOf(await agentInShop.bridge.bridge.requests.list({ status: 'error' }))).toEqual([b[1]]);
    // Twenty by default. A cursor this core didn't make (another run's, or the capture store's own) is refused, so an
    // agent never takes it for the end of the list.
    expect(idsOf(await agentInShop.bridge.bridge.requests.list({}))).toEqual(newestFirst);
    for (const cursor of ['x', `${Date.parse(at(5))}:${a1[2]}`])
      await expect(agentInShop.bridge.bridge.requests.list({ cursor })).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      });
  });

  it("get cuts a record to the caps and fits the bridge's line", async () => {
    const { shop, inShop } = await setUp(f);
    const front = site(f, shop.id, 'shop');
    const body = { type: 'application/json', bytes: 20_000, text: 'é'.repeat(10_000), truncated: false };
    const [heavy, mailer] = capture(f, front, [
      {
        http: http(1, {
          method: 'POST',
          request: { headers: [], body },
          response: { headers: [], body: { ...body, text: 'x'.repeat(20_000) } },
        }),
        app: app(1, {
          queries: Array.from({ length: 150 }, (_, i) => ({
            sql: `select ${i}`,
            bindings: [],
            timeMs: 1,
            connection: 'pgsql',
          })),
          logs: Array.from({ length: 120 }, (_, i) => ({
            level: 'info' as const,
            message: `line ${i}`,
            context: null,
            channel: null,
            at: at(1),
          })),
        }),
      },
      // About 6 MB of mail: capture keeps it whole, an agent gets what fits.
      { http: http(2), app: app(2, { mail: Array.from({ length: 50 }, (_, i) => mail(i)) }) },
    ]);
    const a = await inShop();

    const cut = await a.bridge.bridge.requests.get({ requestId: heavy! });
    expect(Buffer.byteLength(cut.request.body!.text!)).toBeLessThanOrEqual(8 * 1024);
    expect(cut.request.body).toMatchObject({ bytes: 20_000, truncated: true });
    expect(cut.response?.body?.text).toBe('x'.repeat(8 * 1024));
    expect(cut.queries).toHaveLength(100);
    expect(cut.logs).toHaveLength(100);
    expect(cut.truncated).toEqual({ body: true, queries: true, logs: true });
    // The counts say how many there were.
    expect(cut.counts).toMatchObject({ queries: 150, logs: 120 });

    const fitted = await a.bridge.bridge.requests.get({ requestId: mailer! });
    expect(Buffer.byteLength(JSON.stringify(fitted))).toBeLessThan(MCP_BRIDGE_SERVER_LINE_MAX);
    expect(fitted.mail.length).toBeGreaterThan(0);
    expect(fitted.mail.length).toBeLessThan(50);
    expect(fitted.mail.map((each) => each.subject)).toEqual(
      Array.from({ length: fitted.mail.length }, (_, i) => `Order ${i} shipped`),
    );
    expect(fitted.counts.mail).toBe(50);
    // The agent's connection is still open: the next call works.
    await expect(a.bridge.bridge.requests.list({})).resolves.toMatchObject({ items: [{}, {}] });
  });
});
