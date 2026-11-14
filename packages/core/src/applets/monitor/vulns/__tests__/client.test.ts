import { afterEach, describe, expect, it, vi } from 'vitest';

import { BATCH_SIZE, fetchRecords, packageKey } from '../osv/client';
import { feedHarness, GUZZLE, json, OPENSSL, pkg, recorded, recordedBatch, type Sent } from './fixtures';

// Monitor applet design §4.6 steps 4–5 and §4.15: the client against OSV's recorded answers and built ones, through
// the real gate (fetch stubbed behind it). Batches of at most 1,000 queries, two in flight, pages followed; records
// four at a time; 429, oversize answers and answers that aren't OSV's refused with a code and the host only; a body
// holds nothing but ecosystem, name and version.

const signal = new AbortController().signal;
const empty = (sent: Sent) => json({ results: sent.body!.queries.map(() => ({})) });

afterEach(() => vi.unstubAllGlobals());

describe('querybatch', () => {
  it('reads the recorded answer, by package', async () => {
    const osv = feedHarness(() => json(recordedBatch()));
    const packages = [OPENSSL, GUZZLE, pkg('npm', 'axios', '1.5.0'), pkg('npm', 'left-pad', '1.3.0')];
    const found = await osv.feeds.run('osv', () => osv.client.query(packages, signal));
    expect(found.get(packageKey(OPENSSL))).toHaveLength(58);
    expect(found.get(packageKey(GUZZLE))!.map((hit) => hit.id)).toContain('GHSA-q559-8m2m-g699');
    expect(found.get(packageKey(pkg('npm', 'left-pad', '1.3.0')))).toEqual([]);
    expect(osv.sent[0]!.url).toBe('https://api.osv.dev/v1/querybatch');
  });

  it('sends only each package’s ecosystem, name and version, once per key', async () => {
    const osv = feedHarness(empty);
    await osv.feeds.run('osv', () => osv.client.query([GUZZLE, GUZZLE, OPENSSL], signal));
    expect(osv.sent).toHaveLength(1);
    expect(osv.sent[0]!.body).toEqual({
      queries: [
        { package: { ecosystem: 'Packagist', name: 'guzzlehttp/guzzle' }, version: '7.4.4' },
        { package: { ecosystem: 'Ubuntu:24.04:LTS', name: 'openssl' }, version: '3.0.13-0ubuntu3.1' },
      ],
    });
  });

  it('splits into batches of 1,000, at most two in flight', async () => {
    const osv = feedHarness(empty);
    const many = Array.from({ length: BATCH_SIZE * 3 + 1 }, (_, i) => pkg('npm', `p${i}`, '1.0.0'));
    const found = await osv.feeds.run('osv', () => osv.client.query(many, signal));
    expect(osv.sent.map((s) => s.body!.queries.length)).toEqual([1000, 1000, 1000, 1]);
    expect(osv.most()).toBe(2);
    expect(found.size).toBe(many.length);
  });

  it('follows a result’s pages, asking again for that package only', async () => {
    const osv = feedHarness((sent) =>
      json({
        results: sent.body!.queries.map((query) =>
          query.page_token === undefined && query.package['name'] === 'paged'
            ? {
                vulns: [{ id: 'GHSA-aaaa-aaaa-aaaa', modified: '2026-01-01T00:00:00Z' }],
                next_page_token: 't1',
              }
            : query.page_token === 't1'
              ? { vulns: [{ id: 'GHSA-bbbb-bbbb-bbbb', modified: '2026-01-01T00:00:00Z' }] }
              : {},
        ),
      }),
    );
    const paged = pkg('npm', 'paged', '1.0.0');
    const found = await osv.feeds.run('osv', () =>
      osv.client.query([paged, pkg('npm', 'other', '1.0.0')], signal),
    );
    expect(found.get(packageKey(paged))!.map((hit) => hit.id)).toEqual([
      'GHSA-aaaa-aaaa-aaaa',
      'GHSA-bbbb-bbbb-bbbb',
    ]);
    expect(osv.sent[1]!.body!.queries).toEqual([
      { package: { ecosystem: 'npm', name: 'paged' }, version: '1.0.0', page_token: 't1' },
    ]);
  });

  it('refuses 429 as RATE_LIMITED, with when to try again', async () => {
    const osv = feedHarness(
      () => new Response('slow down', { status: 429, headers: { 'retry-after': '120' } }),
    );
    const before = Date.now();
    const error = await osv.feeds
      .run('osv', () => osv.client.query([GUZZLE], signal))
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'RATE_LIMITED', retryable: true });
    const resetAt = Date.parse((error as { data: { resetAt: string } }).data.resetAt);
    expect(resetAt - before).toBeGreaterThanOrEqual(120_000);
    expect(resetAt - before).toBeLessThan(130_000);
  });

  it('refuses an answer that isn’t OSV’s, is too large, or a redirect, naming the host only', async () => {
    for (const answer of [
      () => json({ results: [] }),
      () => json('<html>error</html>'),
      () => json({ results: [{ vulns: [{ id: '<script>', modified: 'x' }] }] }),
      () => new Response('{}', { status: 200, headers: { 'content-length': String(64 * 1024 * 1024) } }),
      () => new Response('oops', { status: 503 }),
      () => new Response('', { status: 302, headers: { location: 'https://elsewhere.example/' } }),
    ]) {
      const osv = feedHarness(answer);
      const error = await osv.feeds
        .run('osv', () => osv.client.query([GUZZLE], signal))
        .catch((e: unknown) => e);
      expect(error).toMatchObject({ code: 'IO_ERROR' });
      expect((error as Error).message).toMatch(/^api\.osv\.dev /);
      expect((error as Error).message).not.toMatch(/guzzle|querybatch|html|oops|elsewhere/);
      // A redirect is never followed.
      expect(osv.sent).toHaveLength(1);
    }
  });
});

describe('records', () => {
  it('fetches each id at most four at a time, leaving out those OSV no longer has', async () => {
    const osv = feedHarness((sent) => {
      const id = decodeURIComponent(sent.url.split('/').pop()!);
      return id === 'GHSA-gone-gone-gone' ? new Response('', { status: 404 }) : json(recorded(id));
    });
    const ids = [
      'GHSA-q559-8m2m-g699',
      'GHSA-wm3w-8rrp-j577',
      'PYSEC-2019-217',
      'GHSA-462w-v97r-4m45',
      'UBUNTU-CVE-2024-2511',
      'GHSA-gone-gone-gone',
    ];
    const records = await osv.feeds.run('osv', () => fetchRecords(osv.client, ids, signal));
    expect(records.map((record) => record.id)).toEqual(ids.slice(0, 5));
    expect(osv.most()).toBe(4);
    expect(osv.sent[0]!.url).toBe('https://api.osv.dev/v1/vulns/GHSA-q559-8m2m-g699');
  });

  it('refuses a record past 1 MiB, or one that isn’t the id asked for', async () => {
    const big = feedHarness(() =>
      json({ ...recorded('GHSA-q559-8m2m-g699'), details: 'x'.repeat(1024 * 1024) }),
    );
    await expect(
      big.feeds.run('osv', () => big.client.record('GHSA-q559-8m2m-g699', signal)),
    ).rejects.toMatchObject({ code: 'IO_ERROR' });
    const other = feedHarness(() => json(recorded('PYSEC-2019-217')));
    await expect(
      other.feeds.run('osv', () => other.client.record('GHSA-q559-8m2m-g699', signal)),
    ).rejects.toMatchObject({ code: 'IO_ERROR' });
  });
});
