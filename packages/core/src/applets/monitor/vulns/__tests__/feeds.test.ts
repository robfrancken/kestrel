import { afterEach, describe, expect, it, vi } from 'vitest';

import { GUZZLE, feedHarness, json, type Sent } from './fixtures';

// Monitor applet design §4.15 and MON-20, the egress test for vulnerability data: with the setting off, nothing is
// asked of the gate and nothing connects; on, a run's rule covers its one host, under the `feed` owner, only while the
// run lasts, and the ledger lists exactly that host under `monitor`; offline mode reaches OSV's dumps and never the API.
// The gate is real; only the fetch behind it is stubbed.

const signal = new AbortController().signal;
const API = { host: 'api.osv.dev', port: 443, protocol: 'https' } as const;
const DUMPS = { host: 'osv-vulnerabilities.storage.googleapis.com', port: 443, protocol: 'https' } as const;
const empty = (sent: Sent) => json({ results: sent.body!.queries.map(() => ({})) });

afterEach(() => vi.unstubAllGlobals());

describe('the OSV feeds through the gate', () => {
  it('off, the default: refused EGRESS_DENIED, with no rule made and nothing sent or listed', async () => {
    const osv = feedHarness(empty);
    osv.set({ 'monitor.vulnerabilityData': false });
    for (const run of [
      () => osv.feeds.run('osv', () => Promise.resolve()),
      () => osv.feeds.run('osvDumps', () => Promise.resolve()),
      () => osv.client.query([GUZZLE], signal),
      () => osv.feeds.download('https://osv-vulnerabilities.storage.googleapis.com/npm/all.zip', signal),
    ])
      await expect(run()).rejects.toMatchObject({ code: 'EGRESS_DENIED', data: { applet: 'monitor' } });
    expect(osv.sent).toEqual([]);
    expect(osv.sink.rows()).toEqual([]);
    expect(osv.gate.isAllowed(API)).toBe(false);
  });

  it('on: api.osv.dev alone, allowed only while the run lasts, and listed under monitor', async () => {
    const osv = feedHarness(empty);
    let during: boolean[] = [];
    await osv.feeds.run('osv', async () => {
      during = [osv.gate.isAllowed(API), osv.gate.isAllowed(DUMPS)];
      await osv.client.query([GUZZLE], signal);
    });
    expect(during).toEqual([true, false]);
    expect(osv.gate.isAllowed(API)).toBe(false);
    expect(
      osv.sink.rows().map(({ host, port, protocol, applet, reason, source, count }) => ({
        host,
        port,
        protocol,
        applet,
        reason,
        source,
        count,
      })),
    ).toEqual([
      {
        ...API,
        applet: 'monitor',
        reason: 'vulnerability data',
        source: { kind: 'feed', id: 'osv' },
        count: 1,
      },
    ]);
  });

  it('offline: the dumps’ host alone, and the API refused', async () => {
    const osv = feedHarness(() => new Response('zip', { status: 200 }));
    osv.set({ 'monitor.vulns.source': 'offline' });
    await expect(osv.feeds.run('osv', () => Promise.resolve())).rejects.toMatchObject({
      code: 'EGRESS_DENIED',
    });
    await osv.feeds.run('osvDumps', async () => {
      expect([osv.gate.isAllowed(API), osv.gate.isAllowed(DUMPS)]).toEqual([false, true]);
      await osv.feeds.download('https://osv-vulnerabilities.storage.googleapis.com/npm/all.zip', signal);
    });
    expect(osv.sink.rows().map((row) => [row.host, row.source])).toEqual([
      ['osv-vulnerabilities.storage.googleapis.com', { kind: 'feed', id: 'osvDumps' }],
    ]);
  });

  it('turned off during a run: the next request is refused before the gate', async () => {
    const osv = feedHarness(empty);
    const run = osv.feeds.run('osv', async () => {
      await osv.client.query([GUZZLE], signal);
      osv.set({ 'monitor.vulnerabilityData': false });
      await osv.client.query([GUZZLE], signal);
    });
    await expect(run).rejects.toMatchObject({ code: 'EGRESS_DENIED' });
    expect(osv.sent).toHaveLength(1);
    expect(osv.gate.isAllowed(API)).toBe(false);
  });

  it('is admitted by its own rule only: another owner’s rule for the host doesn’t let it through', async () => {
    const osv = feedHarness(empty);
    const other = osv.gate.allow({
      ...API,
      purpose: { applet: 'database', reason: 'x', source: { kind: 'connection', id: 'c1' } },
    });
    await expect(osv.client.query([GUZZLE], signal)).rejects.toMatchObject({ code: 'EGRESS_DENIED' });
    expect(osv.sent).toEqual([]);
    other.revoke();
  });
});
