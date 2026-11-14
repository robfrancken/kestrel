import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  defaultSettings,
  suiteError,
  type MonitorPackage,
  type MonitorProjectIgnore,
  type Settings,
} from '@suite/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { openFeedsCache, type FeedsCache } from '../cache';
import type { OsvFeed } from '../feeds';
import type { ScannedPackage } from '../findings';
import type { Dumps } from '../offline';
import { packageKey, type OsvClient, type OsvHit } from '../osv/client';
import type { OsvRecord } from '../osv/schema';
import { createVulnsService, type VulnsService } from '../service';
import { built, COMPOSER_FILE, GUZZLE, memoryTargetStore, OPENSSL, pkg, recorded, scanned } from './fixtures';

// Monitor applet design §4.6 and §4.15: the pipeline after the inventory, on real stores and a real cache, with OSV
// answering from recordings. Only public packages are asked about, and only while the data is on; cached answers are
// used for 24 hours; each scan is diffed against the last; ignores are this computer's or the team's.

const signal = new AbortController().signal;
const SERVER = 's1';
const LONE = 's2';
const PROJECT = 'p1';
const ACME = pkg('Packagist', 'acme/billing', '2.4.0');

describe('the vulnerability service', () => {
  let dir = '';
  let now = 0;
  let settings: Settings;
  let cache: FeedsCache;
  let stores: Map<string, ReturnType<typeof memoryTargetStore>>;
  let hits: Map<string, OsvHit[]>;
  let asked: MonitorPackage[][];
  let fetched: string[];
  let runs: OsvFeed[];
  let pruned: boolean[];
  let failWith: Error | null;
  let team: MonitorProjectIgnore[];
  let service: VulnsService;
  /** Records the tests build, beside the recorded ones. */
  const extra = new Map<string, OsvRecord>();

  const hit = (id: string): OsvHit => ({ id, modified: recorded(id).modified });
  const client: OsvClient = {
    query(packages) {
      if (failWith) return Promise.reject(failWith);
      asked.push([...packages]);
      return Promise.resolve(new Map(packages.map((p) => [packageKey(p), hits.get(packageKey(p)) ?? []])));
    },
    record(id) {
      fetched.push(id);
      return Promise.resolve(extra.get(id) ?? recorded(id));
    },
  };
  const dumps: Dumps = {
    ensure: () => Promise.resolve(),
    records: () => Promise.resolve([] as OsvRecord[]),
    prune: (offline) => {
      pruned.push(offline);
      return Promise.resolve();
    },
  };
  const store = (id: string) => {
    let found = stores.get(id);
    if (!found) {
      found = memoryTargetStore();
      stores.set(id, found);
    }
    return found;
  };

  const server: ScannedPackage[] = [
    scanned(OPENSSL),
    scanned(GUZZLE, 'backend', COMPOSER_FILE),
    scanned(ACME, 'backend', COMPOSER_FILE, true),
  ];
  const facts = { pending: new Map([['libssl3t64', '3.0.13-0ubuntu3.2']]) };

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'suite-vulns-'));
    now = Date.parse('2026-11-14T10:00:00Z');
    settings = { ...defaultSettings(), 'monitor.vulnerabilityData': true };
    cache = openFeedsCache(dir);
    stores = new Map();
    hits = new Map([
      [packageKey(OPENSSL), [hit('UBUNTU-CVE-2024-2511')]],
      [packageKey(GUZZLE), [hit('GHSA-q559-8m2m-g699'), hit('GHSA-wm3w-8rrp-j577')]],
      [packageKey(pkg('Packagist', 'guzzlehttp/guzzle', '7.5.0')), [hit('GHSA-wm3w-8rrp-j577')]],
    ]);
    asked = [];
    fetched = [];
    runs = [];
    pruned = [];
    failWith = null;
    team = [];
    service = createVulnsService({
      feeds: {
        run: (id, run) => {
          runs.push(id);
          return run();
        },
      },
      endOfLife: {
        status: () => ({ enabled: false, lastRefreshAt: null, error: null }),
        refresh: () => Promise.reject(suiteError('EGRESS_DENIED', 'End-of-life data is turned off.')),
      },
      cache,
      client,
      dumps,
      settings: () => settings,
      now: () => now,
      targets: {
        server: (id) => {
          if (id !== SERVER && id !== LONE) throw suiteError('NOT_FOUND', `No watched ${id}`);
          return store(id);
        },
        servers: () => [SERVER, LONE].map((serverId) => ({ serverId, store: store(serverId) })),
        project: (id) => store(id),
        projects: () => [{ projectId: PROJECT, store: store(PROJECT) }],
        linkedProject: (serverId) => (serverId === SERVER ? PROJECT : null),
        fixFacts: (target) => ('serverId' in target ? facts : {}),
        teamIgnores: () => Promise.resolve(team),
        writeTeamIgnores: (_projectId, change) => {
          team = change(team);
          return Promise.resolve();
        },
      },
    });
  });

  afterEach(() => {
    cache.close();
    for (const opened of stores.values()) opened.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('off, the default: matches nothing, asks nothing, and keeps the last findings', async () => {
    settings = defaultSettings();
    const result = await service.match({ serverId: SERVER }, server, facts, signal);
    expect(result).toEqual({
      matched: false,
      counts: { critical: 0, high: 0, medium: 0, low: 0, unknown: 0 },
      added: [],
      fixedFindings: 0,
    });
    expect(asked).toEqual([]);
    expect(runs).toEqual([]);
    // Off, every scan clears the offline dumps away (security review of #834: retention).
    expect(pruned).toEqual([false]);
  });

  it('asks about public packages only, under the feed’s rule, and finds each vulnerability once', async () => {
    const result = await service.match({ serverId: SERVER }, server, facts, signal);
    expect(runs).toEqual(['osv']);
    // Sorted by key, whatever the scan's order.
    expect(asked).toEqual([[GUZZLE, OPENSSL]]);
    expect(result.counts).toEqual({ critical: 0, high: 1, medium: 1, low: 1, unknown: 0 });
    expect(result.added.map((f) => f.primaryId).sort()).toEqual([
      'CVE-2022-31091',
      'CVE-2024-2511',
      'CVE-2026-67355',
    ]);
    const { findings } = await service.list({ serverId: SERVER });
    expect(findings.map((f) => [f.severity, f.package.name])).toEqual([
      ['high', 'guzzlehttp/guzzle'],
      ['medium', 'guzzlehttp/guzzle'],
      ['low', 'openssl'],
    ]);
    expect(findings[2]).toMatchObject({ fixRoute: 'applyUpdates', fixOnServer: true, status: 'open' });
    expect(service.status().osv).toMatchObject({ enabled: true, error: null, source: 'api' });
    expect(service.status().osv.lastRefreshAt).toBe('2026-11-14T10:00:00.000Z');
  });

  it('asks for a new package with every key known here: no request tells what one server holds', async () => {
    await service.match({ serverId: SERVER }, [scanned(GUZZLE, 'backend', COMPOSER_FILE)], {}, signal);
    await service.match({ serverId: LONE }, [scanned(OPENSSL)], facts, signal);
    expect(asked).toEqual([[GUZZLE], [GUZZLE, OPENSSL]]);
  });

  it('lets a key no target needs any more age out, and never sends one again once it is private', async () => {
    const HOUR = 3_600_000;
    await service.match({ serverId: SERVER }, [scanned(GUZZLE, 'backend', COMPOSER_FILE)], {}, signal);
    now += 25 * HOUR;
    // Guzzle goes along to cover OpenSSL, without its stamp renewed.
    await service.match({ serverId: LONE }, [scanned(OPENSSL)], facts, signal);
    now += 24 * HOUR;
    await service.match({ serverId: LONE }, [scanned(OPENSSL)], facts, signal);
    expect(asked).toEqual([[GUZZLE], [GUZZLE, OPENSSL], [OPENSSL]]);

    asked.length = 0;
    await service.match({ serverId: SERVER }, [scanned(GUZZLE, 'backend', COMPOSER_FILE)], {}, signal);
    await service.match(
      { serverId: SERVER },
      [{ ...scanned(GUZZLE, 'backend', COMPOSER_FILE), private: true }],
      {},
      signal,
    );
    now += 25 * HOUR;
    await service.match({ serverId: LONE }, [scanned(OPENSSL)], facts, signal);
    expect(asked).toEqual([[GUZZLE, OPENSSL], [OPENSSL]]);
  });

  it('matches a scan’s inventory with the target’s facts, and marks its packages checked', async () => {
    const items = server.map((p) => ({
      ...p.package,
      scope: p.scope,
      location: p.location,
      private: p.private,
    }));
    expect(await service.matchInventory({ serverId: SERVER }, items, signal)).toEqual({
      counts: { critical: 0, high: 1, medium: 1, low: 1, unknown: 0 },
      newFindings: 3,
      fixedFindings: 0,
    });
    expect(stores.get(SERVER)!.checked).toEqual([now]);
    expect((await service.list({ serverId: SERVER, scope: 'os' })).findings[0]).toMatchObject({
      fixRoute: 'applyUpdates',
    });
    const byPlace = await service.findingsByPackage({ serverId: SERVER });
    expect([...byPlace.values()].sort()).toEqual([1, 2]);
    // Off, nothing is matched and nothing marked.
    settings = defaultSettings();
    await service.matchInventory({ serverId: SERVER }, items, signal);
    expect(stores.get(SERVER)!.checked).toEqual([now]);
  });

  it('asks a RHEL package in each of its product’s streams, and matches the stream that names it (2.64.0)', async () => {
    const nodejs = pkg('Red Hat:enterprise_linux:9', 'nodejs', '1:16.20.1-1.el9');
    const record = built('RHSA-2026-1234', {
      summary: 'nodejs: a flaw',
      affected: [
        {
          package: { ecosystem: 'Red Hat:enterprise_linux:9::appstream', name: 'nodejs' },
          ranges: [{ type: 'ECOSYSTEM', events: [{ introduced: '0' }, { fixed: '1:16.20.2-3.el9_2' }] }],
        },
      ],
    });
    extra.set(record.id, record);
    hits.set(packageKey({ ...nodejs, ecosystem: 'Red Hat:enterprise_linux:9::appstream' }), [
      { id: record.id, modified: record.modified },
    ]);
    const result = await service.match({ serverId: LONE }, [scanned(nodejs)], {}, signal);
    expect(
      asked
        .flat()
        .map((p) => p.ecosystem)
        .sort(),
    ).toEqual(['Red Hat:enterprise_linux:9::appstream', 'Red Hat:enterprise_linux:9::baseos']);
    expect(result.added.map((f) => [f.package.ecosystem, f.package.name, f.fixedVersion])).toEqual([
      ['Red Hat:enterprise_linux:9', 'nodejs', '1:16.20.2-3.el9_2'],
    ]);
  });

  it('uses cached answers for 24 hours, and fetches a record again only when OSV changed it', async () => {
    await service.match({ serverId: SERVER }, server, facts, signal);
    fetched = [];
    now += 3_600_000;
    await service.match({ serverId: LONE }, server, {}, signal);
    expect(asked).toHaveLength(1);
    expect(fetched).toEqual([]);
    now += 24 * 3_600_000;
    hits.set(packageKey(GUZZLE), [{ id: 'GHSA-q559-8m2m-g699', modified: '2027-01-01T00:00:00Z' }]);
    await service.match({ serverId: SERVER }, server, facts, signal);
    expect(asked).toHaveLength(2);
    expect(fetched).toEqual(['GHSA-q559-8m2m-g699']);
  });

  it('diffs each scan against the last: an upgraded package’s fixed finding stays, marked fixed', async () => {
    await service.match({ serverId: SERVER }, server, facts, signal);
    now += 86_400_000;
    const upgraded = [
      scanned(OPENSSL),
      scanned(pkg('Packagist', 'guzzlehttp/guzzle', '7.5.0'), 'backend', COMPOSER_FILE),
    ];
    const result = await service.match({ serverId: SERVER }, upgraded, facts, signal);
    expect(result.fixedFindings).toBe(2);
    expect(result.added.map((f) => f.package.version)).toEqual(['7.5.0']);
    const fixed = await service.list({ serverId: SERVER, status: 'fixed' });
    expect(fixed.findings.map((f) => [f.primaryId, f.fixedAt])).toEqual([
      ['CVE-2022-31091', '2026-11-15T10:00:00.000Z'],
      ['CVE-2026-67355', '2026-11-15T10:00:00.000Z'],
    ]);
  });

  it('notes a failure’s code as the feed’s error and keeps the last findings', async () => {
    await service.match({ serverId: SERVER }, server, facts, signal);
    now += 2 * 86_400_000;
    failWith = suiteError('RATE_LIMITED', 'api.osv.dev asked to wait', { data: { resetAt: 'x' } });
    await expect(service.match({ serverId: SERVER }, server, facts, signal)).rejects.toMatchObject({
      code: 'RATE_LIMITED',
    });
    expect(service.status().osv.error).toBe('RATE_LIMITED');
    expect((await service.list({ serverId: SERVER })).findings).toHaveLength(3);
  });

  it('lists across targets, filters, counts what is open, and refuses a cursor it didn’t give', async () => {
    await service.match({ serverId: SERVER }, server, facts, signal);
    await service.match(
      { projectId: PROJECT },
      [
        scanned(GUZZLE, 'project', {
          kind: 'project',
          projectId: PROJECT,
          file: 'composer.lock',
          dev: false,
        }),
      ],
      {},
      signal,
    );
    const all = await service.list({});
    expect(all.findings).toHaveLength(5);
    expect(all.counts).toMatchObject({ high: 2, medium: 2, low: 1 });
    expect((await service.list({ minSeverity: 'high' })).findings.every((f) => f.severity === 'high')).toBe(
      true,
    );
    expect((await service.list({ scope: 'os' })).findings).toHaveLength(1);
    expect((await service.list({ projectId: PROJECT })).findings.every((f) => f.fixRoute === null)).toBe(
      true,
    );
    await expect(service.list({ cursor: 'eyJvIjo5OTl9' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'invalidRange' },
    });
    await expect(service.list({ serverId: 'gone' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('gives a finding’s details as plain text, and NOT_FOUND for one it doesn’t hold', async () => {
    const { added } = await service.match({ serverId: SERVER }, server, facts, signal);
    const guzzle = added.find((f) => f.primaryId === 'CVE-2022-31091')!;
    const detail = await service.get(guzzle.findingId);
    expect(detail).toMatchObject({ primaryId: 'CVE-2022-31091', publishedAt: '2022-06-21T20:07:16Z' });
    expect(detail.details).toEqual(expect.any(String));
    await expect(service.get('v_none')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('ignores on this computer or for the team, until a later date, and unignores', async () => {
    const { added } = await service.match({ serverId: SERVER }, server, facts, signal);
    const medium = added.find((f) => f.severity === 'medium')!;
    await expect(
      service.ignore({
        findingId: medium.findingId,
        reason: 'Not reachable',
        until: '2026-11-01T00:00:00Z',
        team: false,
      }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'invalidRange' } });

    await service.ignore({ findingId: medium.findingId, reason: 'Not reachable', team: false });
    let listed = await service.list({ serverId: SERVER });
    expect(listed.findings.find((f) => f.findingId === medium.findingId)).toMatchObject({
      status: 'ignored',
      ignore: { reason: 'Not reachable', until: null, team: false },
    });
    expect(listed.counts.medium).toBe(0);
    await service.unignore(medium.findingId);

    await service.ignore({
      findingId: medium.findingId,
      reason: 'Patched',
      until: '2027-01-31T00:00:00Z',
      team: true,
    });
    expect(team).toEqual([
      {
        id: 'CVE-2026-67355',
        package: 'guzzlehttp/guzzle',
        reason: 'Patched',
        until: '2027-01-31T00:00:00Z',
      },
    ]);
    listed = await service.list({ serverId: SERVER, status: 'ignored' });
    expect(listed.findings.map((f) => f.ignore?.team)).toEqual([true]);
    // It ends with its date.
    now = Date.parse('2027-02-01T00:00:00Z');
    expect((await service.list({ serverId: SERVER, status: 'ignored' })).findings).toEqual([]);
    await service.unignore(medium.findingId);
    expect(team).toEqual([]);
  });

  it('refuses a team ignore where no Project holds it', async () => {
    const { added } = await service.match({ serverId: LONE }, server, facts, signal);
    await expect(
      service.ignore({ findingId: added[0]!.findingId, reason: 'r', team: true }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'noProject' } });
  });

  it('refreshes what it knows; off, a refresh is refused; end-of-life data is its own feed’s', async () => {
    await service.match({ serverId: SERVER }, server, facts, signal);
    now += 3_600_000;
    await service.refresh('osv', signal);
    expect(asked).toHaveLength(2);
    expect(asked[1]!.map(packageKey).sort()).toEqual([packageKey(GUZZLE), packageKey(OPENSSL)].sort());
    settings = { ...settings, 'monitor.vulnerabilityData': false };
    await expect(service.refresh('osv', signal)).rejects.toMatchObject({
      code: 'EGRESS_DENIED',
      data: { host: 'api.osv.dev' },
    });
    await expect(service.refresh('endOfLife', signal)).rejects.toMatchObject({ code: 'EGRESS_DENIED' });
    expect(service.status().endOfLife).toEqual({ enabled: false, lastRefreshAt: null, error: null });
  });
});
