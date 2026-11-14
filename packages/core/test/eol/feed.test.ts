import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { MONITOR_EOL_PRODUCTS, suiteError } from '@suite/contracts';
import type { EgressGate } from '@suite/egress';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  createEolFeed,
  EOL_PRODUCT_MAX_BYTES,
  EOL_RETRY_MS,
  EOL_STALE_MS,
  eolPurpose,
  parseEolAnswer,
  type EolFeed,
} from '#core/eol/feed';

// Monitor applet design §4.7, §4.15 and MON-20 (WP 16.12): endoflife.date's data behind `monitor.endOfLifeData`. No
// network: a fake gate answers with the answers recorded in fixtures/endoflife, and records what was asked and how.

const FIXTURES = fileURLToPath(new URL('./fixtures/endoflife/', import.meta.url));
const DAY = 86_400_000;
const NOW = Date.parse('2026-11-14T09:00:00.000Z');

type Fetch = Parameters<EgressGate['fetch']>;
type Rule = Parameters<EgressGate['allow']>[0];

const recorded = (product: string): Response =>
  new Response(readFileSync(`${FIXTURES}${product}.json`), { status: 200 });

describe('the end-of-life feed', () => {
  let dir = '';
  let enabled = true;
  let now = NOW;
  let answer: (product: string) => Response | Promise<Response> = recorded;
  let calls: { url: string; init: RequestInit; purpose: Fetch[2]; options: Fetch[3] }[] = [];
  let rules: { rule: Rule; revoked: boolean }[] = [];

  const gate = {
    allow(rule: Rule) {
      const entry = { rule, revoked: false };
      rules.push(entry);
      return { revoke: () => void (entry.revoked = true) };
    },
    fetch(...[url, init, purpose, options]: Fetch) {
      calls.push({ url, init, purpose, options });
      if (!rules.some((entry) => !entry.revoked))
        return Promise.reject(suiteError('EGRESS_DENIED', 'No rule'));
      return Promise.resolve(answer(/\/products\/([a-z-]+)\/$/.exec(url)?.[1] ?? ''));
    },
  } as unknown as EgressGate;
  const feed = (): EolFeed => createEolFeed({ dir, gate, enabled: () => enabled, now: () => now });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

  beforeEach(() => {
    dir = path.join(mkdtempSync(path.join(tmpdir(), 'suite-eol-')), 'eol');
    enabled = true;
    now = NOW;
    answer = recorded;
    calls = [];
    rules = [];
  });
  afterEach(() => rmSync(path.dirname(dir), { recursive: true, force: true }));

  it('off, the default: asks nothing, refuses a refresh, and has no data to judge by', async () => {
    enabled = false;
    const eol = feed();
    await expect(eol.refresh()).rejects.toMatchObject({
      code: 'EGRESS_DENIED',
      data: { host: 'endoflife.date', port: 443, applet: 'monitor' },
    });
    expect(await eol.ready()).toBeNull();
    expect(eol.status()).toEqual({ enabled: false, lastRefreshAt: null, error: null });
    expect(calls).toEqual([]);
    expect(rules).toEqual([]);
  });

  it('on: asks for each product by name alone, under a rule of its own that ends with the refresh', async () => {
    const eol = feed();
    const data = await eol.refresh();
    expect(calls.map((call) => call.url)).toEqual(
      MONITOR_EOL_PRODUCTS.map((product) => `https://endoflife.date/api/v1/products/${product}/`),
    );
    for (const call of calls) {
      // A GET with no body, no cookie and no header beyond accept; no redirect followed, no other owner's rule.
      expect(Object.keys(call.init).sort()).toEqual(['headers', 'signal']);
      expect(call.init.headers).toEqual({ accept: 'application/json' });
      expect(call.purpose).toEqual(eolPurpose);
      expect(call.options).toEqual({ redirect: 'error', ownRulesOnly: true });
    }
    expect(rules).toHaveLength(1);
    expect(rules[0]?.rule).toMatchObject({
      host: 'endoflife.date',
      port: 443,
      protocol: 'https',
      purpose: eolPurpose,
    });
    expect(rules[0]?.revoked).toBe(true);

    expect(data.fetchedAt).toBe('2026-11-14T09:00:00.000Z');
    expect(data.products.php?.find((release) => release.name === '8.3')).toEqual({
      name: '8.3',
      isEol: false,
      eolFrom: '2027-12-31',
      isEoas: true,
      eoasFrom: '2025-12-31',
      latest: '8.3.36',
    });
    expect(data.products.nginx?.find((release) => release.name === '1.31')).toMatchObject({
      eolFrom: null,
      eoasFrom: null,
    });
    expect(eol.status()).toEqual({ enabled: true, lastRefreshAt: '2026-11-14T09:00:00.000Z', error: null });
    if (process.platform !== 'win32')
      expect(statSync(path.join(dir, 'products.json')).mode & 0o777).toBe(0o600);
  });

  it('keeps its data: a feed on the same folder reads it without asking again', async () => {
    await feed().refresh();
    calls = [];
    const again = feed();
    expect(again.data()?.products.ubuntu?.find((release) => release.name === '24.04')?.eolFrom).toBe(
      '2029-05-31',
    );
    expect(await again.ready()).not.toBeNull();
    expect(calls).toEqual([]);
  });

  it('awaits the first data, refreshes week-old data behind it, and never throws', async () => {
    const eol = feed();
    expect((await eol.ready())?.fetchedAt).toBe('2026-11-14T09:00:00.000Z');
    expect(calls).toHaveLength(12);
    now = NOW + DAY;
    await eol.ready();
    await settle();
    expect(calls).toHaveLength(12);
    now = NOW + EOL_STALE_MS;
    // The week-old data answers at once; the new arrives behind it.
    expect((await eol.ready())?.fetchedAt).toBe('2026-11-14T09:00:00.000Z');
    await settle();
    expect(calls).toHaveLength(24);
    expect(eol.data()?.fetchedAt).toBe('2026-11-21T09:00:00.000Z');

    const offline = createEolFeed({ dir: `${dir}-2`, gate, enabled: () => true, now: () => now });
    answer = () => Promise.reject(new TypeError('fetch failed: getaddrinfo ENOTFOUND endoflife.date'));
    expect(await offline.ready()).toBeNull();
    expect(offline.status().error).toBe('CONNECTION_REFUSED');
    // A list doesn't ask again for an hour; a refresh asked for does.
    calls = [];
    expect(await offline.ready()).toBeNull();
    now += EOL_RETRY_MS - 1;
    expect(await offline.ready()).toBeNull();
    expect(calls).toEqual([]);
    await expect(offline.refresh()).rejects.toMatchObject({ code: 'CONNECTION_REFUSED' });
    expect(calls).toHaveLength(1);
    answer = recorded;
    now += EOL_RETRY_MS;
    expect((await offline.ready())?.products.php).toBeDefined();
  });

  it('fails with a code and its own words, keeping the last data', async () => {
    const eol = feed();
    await eol.refresh();
    const failing = async (response: () => Response, code: string) => {
      answer = response;
      const refresh = eol.refresh();
      await expect(refresh).rejects.toMatchObject({ code });
      await expect(refresh).rejects.not.toThrow(/\/api\/v1|secret/);
      expect(eol.status().error).toBe(code);
      expect(eol.data()?.fetchedAt).toBe('2026-11-14T09:00:00.000Z');
    };
    await failing(() => new Response('secret', { status: 429 }), 'RATE_LIMITED');
    await failing(() => new Response('secret', { status: 503 }), 'IO_ERROR');
    await failing(() => new Response('<html>secret</html>', { status: 200 }), 'IO_ERROR');
    await failing(() => new Response('{"result":{"releases":"secret"}}', { status: 200 }), 'IO_ERROR');

    // An answer past 1 MiB stops being read.
    let pulled = 0;
    const endless = () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            pulled += 1;
            controller.enqueue(new Uint8Array(64 * 1024));
          },
        }),
        { status: 200 },
      );
    await failing(endless, 'IO_ERROR');
    expect(pulled * 64 * 1024).toBeLessThan(EOL_PRODUCT_MAX_BYTES + 3 * 64 * 1024);
    expect(rules.every((entry) => entry.revoked)).toBe(true);
  });

  it('stops asking once it is turned off, and joins a refresh already running', async () => {
    const eol = feed();
    answer = (product) => {
      if (product === 'debian') enabled = false;
      return recorded(product);
    };
    await expect(eol.refresh()).rejects.toMatchObject({ code: 'EGRESS_DENIED' });
    expect(calls.map((call) => call.url.split('/').at(-2))).toEqual(['ubuntu', 'debian']);
    expect(eol.data()).toBeNull();
    expect(rules.every((entry) => entry.revoked)).toBe(true);

    enabled = true;
    answer = recorded;
    calls = [];
    const [first, second] = await Promise.all([eol.refresh(), eol.refresh()]);
    expect(second).toBe(first);
    expect(calls).toHaveLength(12);
  });

  it('keeps of each release only a version-shaped name, its dates and flags, and a version-shaped latest patch', () => {
    const answerText = JSON.stringify({
      result: {
        releases: [
          {
            name: '8.3',
            isEol: false,
            eolFrom: '2027-12-31',
            latest: { name: '<img src=x onerror=alert(1)>' },
            label: '<b>8.3</b>',
          },
          { name: '<script>', isEol: true, eolFrom: '2020-01-01' },
          { name: '8.2', eolFrom: 'soon' },
          {
            name: '8.1',
            isEol: true,
            eolFrom: null,
            isEoas: true,
            eoasFrom: null,
            latest: { name: '8.1.34' },
          },
        ],
      },
    });
    expect(parseEolAnswer(answerText)).toEqual([
      { name: '8.3', isEol: false, eolFrom: '2027-12-31', isEoas: null, eoasFrom: null, latest: null },
      { name: '8.1', isEol: true, eolFrom: null, isEoas: true, eoasFrom: null, latest: '8.1.34' },
    ]);
  });
});
