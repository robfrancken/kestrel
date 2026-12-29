import { CAPTURE_REDACTED, CAPTURE_REDACTED_HEADERS, type CapturedRequest } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { afterEach, describe, expect, it } from 'vitest';

import { SITE_IDS } from '#mock-core/applets/sites/fixtures';
import { record, setup, until } from './helpers';

// capture.* in the mock (capture and snapshot design §8, 2.34.0): the twin of WP 13.20d's service. Each site of the
// `sites` scenario has the router's records of a short visit; turning `full` on "reloads" the pages the app side
// records. Every record is redacted as the core stores it (§5.1).

let teardown: (() => void) | null = null;
afterEach(() => {
  teardown?.();
  teardown = null;
});

function sites() {
  const env = setup({ scenario: 'sites' });
  teardown = env.close;
  return env;
}

const failure = (promise: Promise<unknown>): Promise<unknown> =>
  promise.then(
    () => null,
    (error: unknown) => error,
  );

async function everyRecord(core: CoreClient, siteId: string): Promise<CapturedRequest[]> {
  const page = await core.capture.requests.list({ siteId, filter: { hideAssets: false } });
  return Promise.all(page.items.map(({ requestId }) => core.capture.requests.get({ requestId })));
}

/** Secrets as they would look unredacted: a session cookie, a bearer token, a JWT, an APP_KEY. */
const SECRET_SHAPES = [
  /laravel_session=(?!\[redacted\])/i,
  /Bearer\s+(?!\[redacted\])\S/i,
  /eyJ[\w-]{8,}\./,
  /base64:[A-Za-z0-9+/=]{20,}/,
];

describe('capture modes', () => {
  it('starts every site at http; a Laravel site can record its app side, a plain PHP one can’t', async () => {
    const { core } = sites();
    expect(await core.capture.mode.get({ siteId: SITE_IDS.shop })).toEqual({
      mode: 'http',
      appSupported: true,
      reason: null,
    });
    expect(await core.capture.mode.get({ siteId: SITE_IDS.blog })).toEqual({
      mode: 'http',
      appSupported: false,
      reason: 'notLaravel',
    });
    await expect(core.capture.mode.get({ siteId: 'nope' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('refuses full where the app side can’t record', async () => {
    const { core } = sites();
    expect(
      await failure(core.capture.mode.set({ siteId: SITE_IDS.blog, mode: 'full', explained: true })),
    ).toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'appUnsupported' } });
    expect((await core.capture.mode.get({ siteId: SITE_IDS.blog })).mode).toBe('http');
  });

  it('records the app side after the press: queries with origins, a log, an exception, mail and a job', async () => {
    const { core } = sites();
    const added = record(core, ['capture.requests.added']);
    await core.capture.mode.set({ siteId: SITE_IDS.shop, mode: 'full', explained: true });
    expect((await core.capture.mode.get({ siteId: SITE_IDS.shop })).mode).toBe('full');
    await until(() => added.length > 0);
    expect(added[0]!.payload).toMatchObject({ siteId: SITE_IDS.shop, dropped: 0 });
    const records = await everyRecord(core, SITE_IDS.shop);
    const refund = records.find((r) => r.app && r.method === 'POST');
    expect(refund).toBeDefined();
    expect(refund!.queries.length).toBeGreaterThan(0);
    expect(refund!.queries.every((q) => q.origin !== null && q.origin !== undefined)).toBe(true);
    expect(refund!.counts).toMatchObject({ queries: refund!.queries.length, errors: 1, mail: 1, jobs: 1 });
    expect(refund!.exceptions).toHaveLength(1);
    expect(refund!.route).toEqual({ name: 'refunds.store', uri: 'refunds' });
  });

  it('records the router’s side only at http, and nothing at off', async () => {
    const { core } = sites();
    const http = await everyRecord(core, SITE_IDS.shop);
    expect(http.length).toBeGreaterThan(0);
    for (const r of http) expect(r).toMatchObject({ app: false, queries: [], logs: [], mail: [], jobs: [] });
    await core.capture.mode.set({ siteId: SITE_IDS.shop, mode: 'off' });
    await core.capture.requests.clear({ siteId: SITE_IDS.shop });
    await core.capture.mode.set({ siteId: SITE_IDS.shop, mode: 'http' });
    expect((await core.capture.requests.list({ siteId: SITE_IDS.shop })).items).toEqual([]);
  });

  it('gives a branch site its main site’s choice until it has its own', async () => {
    const { core } = sites();
    await core.capture.mode.set({ siteId: SITE_IDS.shop, mode: 'full', explained: true });
    expect((await core.capture.mode.get({ siteId: SITE_IDS.featureX })).mode).toBe('full');
    await core.capture.mode.set({ siteId: SITE_IDS.featureX, mode: 'http' });
    expect((await core.capture.mode.get({ siteId: SITE_IDS.featureX })).mode).toBe('http');
    expect((await core.capture.mode.get({ siteId: SITE_IDS.shop })).mode).toBe('full');
  });
});

describe('capture records', () => {
  it('lists newest first, hides assets unless asked, and gets each record whole', async () => {
    const { core } = sites();
    const shown = await core.capture.requests.list({ siteId: SITE_IDS.shop });
    const all = await core.capture.requests.list({ siteId: SITE_IDS.shop, filter: { hideAssets: false } });
    expect(shown.items.every((item) => !item.asset)).toBe(true);
    expect(all.items.some((item) => item.asset)).toBe(true);
    const times = all.items.map((item) => item.startedAt);
    expect(times).toEqual([...times].sort().reverse());
    const [first] = all.items;
    const whole = await core.capture.requests.get({ requestId: first!.requestId });
    expect(whole).toMatchObject({ ...first!, path: whole.path });
  });

  // Hunt 7: the list's path keeps its query, as the core lists it; the record keeps them apart.
  it('lists a path with its query', async () => {
    const { core } = sites();
    const all = await core.capture.requests.list({ siteId: SITE_IDS.shop, filter: { hideAssets: false } });
    const orders = all.items.find((item) => item.path.startsWith('/orders'));
    expect(orders?.path).toBe('/orders?page=2');
    const whole = await core.capture.requests.get({ requestId: orders!.requestId });
    expect(whole).toMatchObject({ path: '/orders', query: [{ key: 'page', value: '2' }] });
  });

  it('filters by text, status and errors', async () => {
    const { core } = sites();
    const list = (filter: object) =>
      core.capture.requests.list({ siteId: SITE_IDS.shop, filter: { hideAssets: false, ...filter } });
    const refunds = await list({ text: 'refund' });
    expect(refunds.items.length).toBeGreaterThan(0);
    expect(refunds.items.every((item) => item.path.includes('refund'))).toBe(true);
    const errors = await list({ status: 'error' });
    expect(errors.items.every((item) => item.status !== null && item.status >= 400)).toBe(true);
    const ok = await list({ status: 'ok' });
    expect(ok.items.every((item) => item.status !== null && item.status < 400)).toBe(true);
    expect(errors.items.length + ok.items.length).toBe((await list({})).items.length);
  });

  it('pages with a cursor and keeps within a time window', async () => {
    const { core } = sites();
    const all = (await core.capture.requests.list({ siteId: SITE_IDS.shop, filter: { hideAssets: false } }))
      .items;
    const first = await core.capture.requests.list({
      siteId: SITE_IDS.shop,
      filter: { hideAssets: false },
      limit: 2,
    });
    expect(first.items).toEqual(all.slice(0, 2));
    expect(first.next).not.toBeNull();
    const second = await core.capture.requests.list({
      siteId: SITE_IDS.shop,
      filter: { hideAssets: false },
      limit: 2,
      cursor: first.next!,
    });
    expect(second.items).toEqual(all.slice(2, 4));
    const until = all[1]!.startedAt;
    const older = await core.capture.requests.list({
      siteId: SITE_IDS.shop,
      filter: { hideAssets: false },
      until,
    });
    expect(older.items.every((item) => item.startedAt < until)).toBe(true);
  });

  it('redacts cookies, authorization, secret-looking fields and the site’s .env secrets', async () => {
    const { core } = sites();
    await core.capture.mode.set({ siteId: SITE_IDS.shop, mode: 'full', explained: true });
    const records = await everyRecord(core, SITE_IDS.shop);
    const redactedHeaders: readonly string[] = CAPTURE_REDACTED_HEADERS;
    let seen = 0;
    for (const r of records) {
      for (const [name, value] of [...r.request.headers, ...(r.response?.headers ?? [])])
        if (redactedHeaders.includes(name.toLowerCase())) {
          seen += 1;
          expect(value, name).toBe(CAPTURE_REDACTED);
        }
      for (const { key, value } of r.query) if (key === '_token') expect(value).toBe(CAPTURE_REDACTED);
      const text = JSON.stringify(r);
      for (const shape of SECRET_SHAPES) expect(text, String(shape)).not.toMatch(shape);
    }
    expect(seen).toBeGreaterThan(0);
  });

  it('answers NOT_FOUND for an unknown id or site, and clears a site', async () => {
    const { core } = sites();
    await expect(
      core.capture.requests.get({ requestId: 'r_0192f3a47b2c7d4e8f901a2b3c4d5e6f' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(core.capture.requests.list({ siteId: 'nope' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const [first] = (await core.capture.requests.list({ siteId: SITE_IDS.shop })).items;
    await core.capture.requests.clear({ siteId: SITE_IDS.shop });
    expect(await core.capture.requests.list({ siteId: SITE_IDS.shop })).toEqual({
      items: [],
      next: null,
      dropped: 0,
    });
    await expect(core.capture.requests.get({ requestId: first!.requestId })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('exports records into the chosen folder as one NDJSON file', async () => {
    const { core } = sites();
    const { items } = await core.capture.requests.list({ siteId: SITE_IDS.shop });
    const { file } = await core.capture.export({
      requestIds: items.slice(0, 2).map((item) => item.requestId),
      path: '/Users/dev/Desktop',
    });
    expect(file).toMatch(/^\/Users\/dev\/Desktop\/shop-requests-[\dT-]+\.ndjson$/);
    await expect(
      core.capture.export({ requestIds: ['r_0192f3a47b2c7d4e8f901a2b3c4d5e6f'], path: '/Users/dev/Desktop' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('drops a removed site’s records', async () => {
    const { core } = sites();
    const [first] = (await core.capture.requests.list({ siteId: SITE_IDS.blog })).items;
    await core.sites.remove({ siteId: SITE_IDS.blog });
    await expect(core.capture.requests.get({ requestId: first!.requestId })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
});
