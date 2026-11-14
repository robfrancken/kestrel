import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { defaultSettings, suiteError } from '@suite/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import yazl from 'yazl';

import { openFeedsCache, type FeedsCache } from '../cache';
import { createDumps, dumpOf, type Dumps } from '../offline';
import { createVulnsService } from '../service';
import { built, COMPOSER_FILE, GUZZLE, memoryTargetStore, pkg, recorded, scanned } from './fixtures';

// Offline mode (monitor applet design §4.6, D9): OSV's dump for an ecosystem, downloaded at most daily and indexed by
// the packages its records name; matching reads the records named and decides from their ranges here. The dump is a
// zip built in the test, served by a fake download: nothing connects.

const signal = new AbortController().signal;

async function zipOf(entries: Record<string, string | Buffer>): Promise<Buffer> {
  const zip = new yazl.ZipFile();
  for (const [name, content] of Object.entries(entries))
    zip.addBuffer(typeof content === 'string' ? Buffer.from(content) : content, name);
  zip.end();
  const chunks: Buffer[] = [];
  for await (const chunk of zip.outputStream) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

describe('offline mode', () => {
  let dir = '';
  let now = 0;
  let cache: FeedsCache;
  let enabled = true;
  let served: Buffer | null;
  let downloads: string[];
  let dumps: Dumps;

  beforeEach(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'suite-osv-dumps-'));
    now = Date.parse('2026-11-14T10:00:00Z');
    enabled = true;
    cache = openFeedsCache(dir);
    downloads = [];
    served = await zipOf({
      'GHSA-q559-8m2m-g699.json': JSON.stringify(recorded('GHSA-q559-8m2m-g699')),
      'GHSA-wm3w-8rrp-j577.json': JSON.stringify(recorded('GHSA-wm3w-8rrp-j577')),
      'GHSA-dead-dead-dead.json': JSON.stringify({
        ...built('GHSA-dead-dead-dead', { withdrawn: '2026-01-01T00:00:00Z' }),
        affected: [{ package: { ecosystem: 'Packagist', name: 'guzzlehttp/guzzle' } }],
      }),
      'GHSA-lies-lies-lies.json': JSON.stringify(recorded('PYSEC-2019-217')),
      'notes.txt': 'not a record',
      'GHSA-junk-junk-junk.json': '{ not json',
    });
    dumps = createDumps({
      download: (url) => {
        downloads.push(url);
        return Promise.resolve(
          served === null ? null : new Response(new Uint8Array(served), { status: 200 }),
        );
      },
      cache,
      dataDir: dir,
      now: () => now,
      yieldTo: () => Promise.resolve(),
      enabled: () => enabled,
    });
  });

  afterEach(() => {
    cache.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('names each ecosystem’s dump, and none for an ecosystem OSV has no dump of here', () => {
    expect(dumpOf('Ubuntu:24.04:LTS')).toBe('Ubuntu');
    expect(dumpOf('Rocky Linux:9')).toBe('Rocky Linux');
    expect(dumpOf('crates.io')).toBe('crates.io');
    expect(dumpOf('Maven')).toBeNull();
    expect(dumpOf('constructor')).toBeNull();
  });

  it('downloads a dump at most daily, and indexes the records that name each package', async () => {
    await dumps.ensure(['Packagist'], signal);
    expect(downloads).toEqual(['https://osv-vulnerabilities.storage.googleapis.com/Packagist/all.zip']);
    // The withdrawn record, the one whose id isn't its file's, and what isn't a record are left out.
    expect(cache.offlineIds('Packagist', 'guzzlehttp/guzzle').sort()).toEqual([
      'GHSA-q559-8m2m-g699',
      'GHSA-wm3w-8rrp-j577',
    ]);
    await dumps.ensure(['Packagist'], signal);
    expect(downloads).toHaveLength(1);
    now += 25 * 3_600_000;
    await dumps.ensure(['Packagist'], signal);
    expect(downloads).toHaveLength(2);
    const read = await dumps.records('Packagist', new Set(['GHSA-q559-8m2m-g699']), signal);
    expect(read.map((record) => record.id)).toEqual(['GHSA-q559-8m2m-g699']);
  });

  it('stops a download when offline matching is turned off while it streams, and keeps nothing', async () => {
    const bytes = served!;
    const streamed = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.subarray(0, 64));
        enabled = false;
        controller.enqueue(bytes.subarray(64));
        controller.close();
      },
    });
    const off = createDumps({
      download: () => Promise.resolve(new Response(streamed, { status: 200 })),
      cache,
      dataDir: dir,
      now: () => now,
      yieldTo: () => Promise.resolve(),
      enabled: () => enabled,
    });
    await expect(off.ensure(['Packagist'], signal)).rejects.toMatchObject({ code: 'EGRESS_DENIED' });
    expect(cache.dumpFetchedAt('Packagist')).toBeNull();
    expect(readdirSync(path.join(dir, 'monitor', 'osv'))).toEqual([]);
  });

  it('refuses a dump whose index would hold more rows than its cap, and keeps nothing of it', async () => {
    const capped = createDumps({
      download: () =>
        Promise.resolve(new Response(served === null ? null : new Uint8Array(served), { status: 200 })),
      cache,
      dataDir: dir,
      now: () => now,
      yieldTo: () => Promise.resolve(),
      enabled: () => true,
      rowsMax: 1,
    });
    await expect(capped.ensure(['Packagist'], signal)).rejects.toMatchObject({ code: 'IO_ERROR' });
    expect(cache.dumpFetchedAt('Packagist')).toBeNull();
  });

  it('keeps a dump a scan needed within a week, and removes every dump once offline matching is off', async () => {
    await dumps.ensure(['Packagist'], signal);
    now += 6 * 24 * 3_600_000;
    await dumps.ensure(['npm'], signal);
    now += 2 * 24 * 3_600_000;
    await dumps.prune(true);
    // Packagist was last read 8 days ago: its index and file go; npm, read 2 days ago, stays.
    expect(cache.dumps().map((kept) => kept.dump)).toEqual(['npm']);
    expect(cache.offlineIds('Packagist', 'guzzlehttp/guzzle')).toEqual([]);
    expect(readdirSync(path.join(dir, 'monitor', 'osv'))).toEqual(['npm.zip']);
    await dumps.prune(false);
    expect(cache.dumps()).toEqual([]);
    expect(existsSync(path.join(dir, 'monitor', 'osv'))).toBe(false);
  });

  it('downloads a dump once when two scans need it at the same time (security review)', async () => {
    await Promise.all([dumps.ensure(['Packagist'], signal), dumps.ensure(['Packagist', 'npm'], signal)]);
    expect(downloads.filter((url) => url.includes('/Packagist/'))).toHaveLength(1);
    expect(cache.offlineIds('Packagist', 'guzzlehttp/guzzle')).toHaveLength(2);
  });

  it('keeps nothing of a dump it couldn’t get, or that isn’t a zip', async () => {
    served = null;
    await expect(dumps.ensure(['npm'], signal)).rejects.toMatchObject({ code: 'IO_ERROR' });
    served = Buffer.from('not a zip');
    await expect(dumps.ensure(['npm'], signal)).rejects.toMatchObject({ code: 'IO_ERROR' });
    expect(cache.dumpFetchedAt('npm')).toBeNull();
    expect(readdirSync(path.join(dir, 'monitor', 'osv')).filter((name) => name.endsWith('.part'))).toEqual(
      [],
    );
  });

  it('matches by the records’ own ranges, under the dumps’ rule, and asks the API nothing', async () => {
    const store = memoryTargetStore();
    const runs: string[] = [];
    const service = createVulnsService({
      feeds: {
        run: (id, run) => {
          runs.push(id);
          return run();
        },
      },
      endOfLife: {
        status: () => ({ enabled: false, lastRefreshAt: null, error: null }),
        refresh: () => Promise.reject(suiteError('EGRESS_DENIED', 'off')),
      },
      cache,
      client: {
        query: () => Promise.reject(new Error('the API was asked')),
        record: () => Promise.reject(new Error('the API was asked')),
      },
      dumps,
      targets: {
        server: () => store,
        servers: () => [{ serverId: 's1', store }],
        project: () => store,
        projects: () => [],
        linkedProject: () => null,
        fixFacts: () => ({}),
        teamIgnores: () => Promise.resolve([]),
        writeTeamIgnores: () => Promise.resolve(),
      },
      settings: () => ({
        ...defaultSettings(),
        'monitor.vulnerabilityData': true,
        'monitor.vulns.source': 'offline',
      }),
      now: () => now,
    });
    const result = await service.match(
      { serverId: 's1' },
      [
        scanned(GUZZLE, 'backend', COMPOSER_FILE),
        scanned(pkg('Packagist', 'guzzlehttp/guzzle', '7.16.0'), 'backend', {
          ...COMPOSER_FILE,
          file: 'b/installed.json',
        }),
      ],
      {},
      signal,
    );
    expect(runs).toEqual(['osvDumps']);
    expect(result.added.map((f) => [f.package.version, f.primaryId]).sort()).toEqual([
      ['7.4.4', 'CVE-2022-31091'],
      ['7.4.4', 'CVE-2026-67355'],
    ]);
    store.close();
    expect(existsSync(path.join(dir, 'monitor', 'osv', 'packagist.zip'))).toBe(true);
  });
});
