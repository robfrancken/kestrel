import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { CAPTURE_REDACTED, type CaptureAppUnsupportedReason } from '@suite/contracts';
import Database from 'better-sqlite3';
import type { CaptureBatch, CaptureSite, RouterRecord } from '@suite/egress';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { captureHookFor } from '#core/capture/php/hook';
import { captureService, type CaptureService } from '#core/capture/service';
import { openCaptureStore } from '#core/capture/store';
import { pathGrantsOf } from '#core/files';
import { silentLogger } from '#core/index';
import type { CoreServices } from '#core/services';
import { createMemoryStore } from '#core/store/memory';
import type { AppStore, SiteRecord } from '#core/store/types';

// The capture service (capture and snapshot design §4.2, §4.5, §5, §8; WP 13.20d) on a core with a memory store: the
// router's batches and the hook's spool lines are redacted, joined by id within one site and stored per site; modes
// go to the router (and to every worker, through 13.20b's wrapper) and to the hook; `full` only where the app can
// record; Clear, retention, export into a chosen folder, and the records a finding copies.

let dataDir: string;
let store: AppStore;
let core: CoreServices;
let service: CaptureService;
let events: { event: string; payload: unknown }[];
let routerSites: CaptureSite[][];
let captured: ((batch: Omit<CaptureBatch, 'seq'>) => void) | null;
let restarted: string[];
let support: Record<string, CaptureAppUnsupportedReason | null>;
let shop: SiteRecord;
let blog: SiteRecord;
let branch: SiteRecord;

const id = (n: number) => `r_0193a8f0c1d27abc8def${String(n).padStart(12, '0')}`;
const record = (siteId: string, n: number, patch: Partial<RouterRecord> = {}): RouterRecord => ({
  requestId: id(n),
  siteId,
  host: 'shop.localhost',
  secure: false,
  via: 'router',
  visitor: null,
  method: 'GET',
  path: `/p/${n}`,
  query: '',
  startedAt: Date.now() - 1_000 + n,
  upstreamMs: 1,
  ms: 2,
  request: { headers: [['Cookie', 'session=abc']], body: null },
  response: { status: 200, headers: [], body: null },
  asset: false,
  upgrade: false,
  complete: true,
  bodyTruncated: false,
  dropped: null,
  ...patch,
});
const spoolLine = (n: number) =>
  `\u001e${JSON.stringify({
    v: 1,
    requestId: id(n),
    shared: false,
    method: 'GET',
    path: `/p/${n}`,
    startedAt: new Date().toISOString(),
    ms: 1,
    memoryPeakBytes: 1,
    status: 200,
    route: { name: 'p', uri: 'p/{n}' },
    queries: [{ sql: 'select 1', bindings: [], timeMs: 1, connection: 'mysql' }],
    logs: [],
    exceptions: [],
    mail: [],
    jobs: [],
    truncated: { queries: false, logs: false, exceptions: false, mail: false, jobs: false },
  })}\n`;

function site(name: string, patch: Partial<SiteRecord> = {}): SiteRecord {
  const root = path.join(dataDir, 'projects', name);
  mkdirSync(root, { recursive: true });
  return store.sites.insert({
    name,
    slug: name,
    rootPath: root,
    projectId: null,
    environmentKey: null,
    phpSetting: 'auto',
    processes: {},
    branch: null,
    ...patch,
  });
}

beforeEach(() => {
  dataDir = mkdtempSync(path.join(tmpdir(), 'suite-capture-service-'));
  store = createMemoryStore();
  events = [];
  routerSites = [];
  captured = null;
  restarted = [];
  core = {
    store,
    paths: { dataDir, tempDir: path.join(dataDir, 'tmp'), logsDir: path.join(dataDir, 'logs') },
    events: { broadcast: (event: string, payload: unknown) => void events.push({ event, payload }) },
    logger: silentLogger,
  } as unknown as CoreServices;
  shop = site('shop');
  blog = site('blog');
  branch = site('shop-feature', {
    branch: {
      name: 'feature',
      slug: 'feature',
      ref: 'refs/heads/feature',
      head: { sha: 'a'.repeat(40), subject: 'x', fetchedAt: null },
      mainSiteId: shop.id,
      worktreePath: shop.rootPath,
      database: null,
      run: null,
    },
  });
  support = { [shop.id]: null, [branch.id]: null, [blog.id]: 'notLaravel' };
  service = captureService(core);
  service.attach(
    {
      setCapture: (sites) => void routerSites.push([...sites]),
      onCaptured: (listener) => void (captured = listener),
    },
    {
      hosts: (site) => [`${site.slug}.localhost`],
      appSupport: (site) => Promise.resolve(support[site.id] ?? null),
      restartPhp: (siteId) => {
        restarted.push(siteId);
        return Promise.resolve();
      },
    },
  );
});
afterEach(() => {
  service.close();
  rmSync(dataDir, { recursive: true, force: true });
});

const modes = () => Object.fromEntries((routerSites.at(-1) ?? []).map((each) => [each.siteId, each.mode]));

describe('the capture service', () => {
  it('stores the router’s records redacted, for the site they name, and says so at most four times a second', async () => {
    captured!({ records: [record(shop.id, 1), record('no-such-site', 2)], dropped: { [shop.id]: 3 } });
    await service.drain();

    const page = await service.list({ siteId: shop.id });
    expect(page.items.map((item) => item.path)).toEqual(['/p/1']);
    expect(page.dropped).toBe(3);
    expect((await service.get(id(1))).request.headers).toEqual([['Cookie', CAPTURE_REDACTED]]);
    await expect(service.get(id(2))).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(events).toEqual([
      { event: 'capture.requests.added', payload: { siteId: shop.id, count: 1, dropped: 3 } },
    ]);
  });

  it('queues at most 32 MiB of bodies for the store, counting the rest as dropped', async () => {
    const body = {
      type: 'text/plain',
      encoding: null,
      bytes: 1,
      kept: new Uint8Array(20 * 1024 * 1024),
      truncated: false,
    };
    const heavy = (n: number) => record(shop.id, n, { request: { headers: [], body } });
    captured!({ records: [heavy(1), heavy(2)], dropped: {} });
    await service.drain();

    const page = await service.list({ siteId: shop.id });
    expect(page.items.map((item) => item.path)).toEqual(['/p/1']);
    expect(page.dropped).toBe(1);
  });

  it('joins the hook’s spool lines with the router’s records by id, within one site only', async () => {
    captured!({ records: [record(shop.id, 1), record(blog.id, 2)], dropped: {} });
    for (const [owner, n] of [
      [shop, 1],
      [shop, 2],
    ] as const) {
      const spool = path.join(dataDir, 'capture', 'sites', owner.id, 'spool');
      mkdirSync(spool, { recursive: true });
      writeFileSync(path.join(spool, `${100 + n}.ndjson`), spoolLine(n));
    }
    await service.drain(Date.now());
    await service.drain(Date.now() + 2_000);

    expect(await service.get(id(1))).toMatchObject({ siteId: shop.id, via: 'router', app: true });
    const shopTwo = (await service.list({ siteId: shop.id })).items.find((item) => item.requestId === id(2));
    expect(shopTwo).toMatchObject({ via: 'app', app: true });
    const blogTwo = (await service.list({ siteId: blog.id })).items.find((item) => item.requestId === id(2));
    expect(blogTwo).toMatchObject({ via: 'router', app: false });
  });

  it('sends each site’s mode to the router: http by default, a branch its main site’s', async () => {
    service.sync();
    expect(modes()).toEqual({ [shop.id]: 'http', [blog.id]: 'http', [branch.id]: 'http' });
    expect(routerSites.at(-1)!.find((each) => each.siteId === shop.id)?.hosts).toEqual(['shop.localhost']);

    await service.setMode({ siteId: shop.id, mode: 'full', explained: true });

    expect(modes()).toMatchObject({ [shop.id]: 'full', [branch.id]: 'full' });
    expect(await service.mode(branch.id)).toEqual({ mode: 'full', appSupported: true, reason: null });
    // shop, and its branch site, which takes shop's mode (review of #366).
    expect(restarted.sort()).toEqual([shop.id, branch.id].sort());
    expect(await captureHookFor(core, shop.id)).not.toBeNull();
  });

  it('refuses full where the app side can’t record, and restarts PHP only when the app side changes', async () => {
    expect(await service.mode(blog.id)).toEqual({ mode: 'http', appSupported: false, reason: 'notLaravel' });
    await expect(service.setMode({ siteId: blog.id, mode: 'full', explained: true })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'appUnsupported' },
    });
    await service.setMode({ siteId: blog.id, mode: 'off' });
    expect(modes()[blog.id]).toBe('off');
    expect(restarted).toEqual([]);
    await service.setMode({ siteId: shop.id, mode: 'full', explained: true });
    await service.setMode({ siteId: shop.id, mode: 'off' });
    expect(restarted.filter((siteId) => siteId === shop.id)).toEqual([shop.id, shop.id]);
    expect(await captureHookFor(core, shop.id)).toBeNull();
    await expect(service.mode('no-such-site')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('clears the cached package manifest when a site’s root changes', () => {
    service.sync();
    const dir = path.join(dataDir, 'capture', 'sites', shop.id);
    writeFileSync(path.join(dir, 'packages.php'), '<?php return [];');
    service.sync();
    expect(existsSync(path.join(dir, 'packages.php'))).toBe(true);

    // As if the site had been at another folder when its manifest was built.
    const other = openCaptureStore(dir, shop.id);
    other.setMeta('root', path.join(dataDir, 'projects', 'shop-before'));
    other.close();
    service.sync();

    expect(existsSync(path.join(dir, 'packages.php'))).toBe(false);
  });

  it('clears a site’s records, sweeps those past retention, and forgets a removed site’s folder', async () => {
    const old = Date.now() - 25 * 3_600_000;
    captured!({ records: [record(shop.id, 1, { startedAt: old }), record(shop.id, 2)], dropped: {} });
    await service.drain();
    // The drain brings a record older than retention to the window's edge, as of its write; a sweep in the same
    // millisecond keeps it, so this one runs a millisecond on.
    service.sweep(Date.now() + 1);
    expect((await service.list({ siteId: shop.id })).items.map((item) => item.path)).toEqual(['/p/2']);

    await service.clear(shop.id);
    expect((await service.list({ siteId: shop.id })).items).toEqual([]);

    service.forget(shop.id);
    expect(existsSync(path.join(dataDir, 'capture', 'sites', shop.id))).toBe(false);
  });

  it('exports only into a folder the user chose, as one private NDJSON file of redacted records', async () => {
    captured!({ records: [record(shop.id, 1), record(shop.id, 2)], dropped: {} });
    await service.drain();
    const folder = realpathSync(mkdtempSync(path.join(tmpdir(), 'suite-capture-export-')));

    await expect(service.exportRequests({ requestIds: [id(1)], path: folder })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'notChosen' },
    });
    await pathGrantsOf(core).grant('folder', [folder]);
    const { file } = await service.exportRequests({ requestIds: [id(1), id(2)], path: folder });

    expect(path.dirname(file)).toBe(folder);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const lines = readFileSync(file, 'utf8').trim().split('\n');
    expect(lines.map((line) => (JSON.parse(line) as { requestId: string }).requestId)).toEqual([
      id(1),
      id(2),
    ]);
    expect(readFileSync(file, 'utf8')).not.toContain('session=abc');
    expect(readdirSync(folder)).toHaveLength(1);
    rmSync(folder, { recursive: true, force: true });
  });

  it('copies a step’s records for a finding: by ids, or a site and a time window, at most 200', async () => {
    captured!({ records: Array.from({ length: 3 }, (_, n) => record(shop.id, n + 1)), dropped: {} });
    await service.drain();

    const byIds = await service.forFinding(
      { siteId: shop.id, requestIds: [id(3), id(1)] },
      new AbortController().signal,
    );
    expect(byIds.requests.map((request) => request.requestId)).toEqual([id(3), id(1)]);
    const all = await service.forFinding({ siteId: shop.id }, new AbortController().signal);
    expect(all).toMatchObject({ truncated: false });
    expect(all.requests).toHaveLength(3);
    expect(all.requests.every((request) => request.request.headers[0]?.[1] === CAPTURE_REDACTED)).toBe(true);
    expect(all.invalid).toBe(0);
  });

  it('counts the records it leaves out because they failed their schema (WP 14.14a)', async () => {
    captured!({ records: Array.from({ length: 3 }, (_, n) => record(shop.id, n + 1)), dropped: {} });
    await service.drain();
    // A record stored with a cookie unredacted (an older core, a damaged file) never reaches a finding.
    const file = new Database(path.join(dataDir, 'capture', 'sites', shop.id, 'capture.db'));
    file
      .prepare(`UPDATE requests SET http = json_set(http, '$.request.headers', json(?)) WHERE request_id = ?`)
      .run(JSON.stringify([['cookie', 'session=abc']]), id(2));
    file.close();

    const byIds = await service.forFinding(
      { siteId: shop.id, requestIds: [id(1), id(2), id(3)] },
      new AbortController().signal,
    );
    expect(byIds.requests.map((request) => request.requestId)).toEqual([id(1), id(3)]);
    expect(byIds).toMatchObject({ truncated: false, invalid: 1 });
    expect(await service.forFinding({ siteId: shop.id }, new AbortController().signal)).toMatchObject({
      invalid: 1,
    });
  });

  it('dates a record from the future at now, so it expires like the rest', async () => {
    captured!({
      records: [record(shop.id, 1, { startedAt: Date.parse('2999-01-01T00:00:00Z') })],
      dropped: {},
    });
    await service.drain();

    const [item] = (await service.list({ siteId: shop.id })).items;
    expect(Date.parse(item!.startedAt)).toBeLessThanOrEqual(Date.now() + 60_000);
  });

  it('restarts a branch site that inherits its main site’s switch to full', async () => {
    await service.setMode({ siteId: shop.id, mode: 'full', explained: true });
    expect(restarted.sort()).toEqual([shop.id, branch.id].sort());
  });

  it('yields to the event loop while it stores a large batch, and stores nothing for a site removed meanwhile', async () => {
    const big = (n: number) =>
      record(shop.id, n, {
        response: {
          status: 200,
          headers: [],
          body: {
            type: 'text/plain',
            encoding: null,
            bytes: 1,
            kept: new Uint8Array(512 * 1024).fill(97),
            truncated: false,
          },
        },
      });
    captured!({ records: Array.from({ length: 8 }, (_, n) => big(n + 1)), dropped: {} });
    let ticks = 0;
    const tick = setInterval(() => (ticks += 1), 0);
    await service.drain();
    clearInterval(tick);
    expect(ticks).toBeGreaterThan(0);

    captured!({ records: [record(blog.id, 20)], dropped: {} });
    store.sites.remove(blog.id);
    service.forget(blog.id);
    await service.drain();
    expect(existsSync(path.join(dataDir, 'capture', 'sites', blog.id))).toBe(false);
  });
});
