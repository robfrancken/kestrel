import { lstatSync, readdirSync, rmSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';

import {
  CAPTURE_PAGE_MAX,
  CAPTURED_REQUEST_ID_PATTERN,
  CapturedRequestSchema,
  suiteError,
  type CaptureAppUnsupportedReason,
  type CapturedRequest,
  type CapturedRequestPage,
  type CaptureMode,
  type CaptureModeState,
  type CORE_METHODS,
  type ParamsOf,
} from '@suite/contracts';
import { recordBytes, type CaptureBatch, type CaptureSite, type RouterRecord } from '@suite/egress';

import { pathGrantsOf } from '#core/files';
import { readTextNoFollow } from '#core/files/read';
import { createThrottle, type Throttle } from '#core/jobs/throttle';
import type { CoreServices } from '#core/services';
import type { SiteRecord } from '#core/store/types';
import { captureSiteDir, useCaptureModes } from './php/hook';
import { appPart, envSecrets, httpPart, type AppPart, type HttpPart } from './redact';
import { sweepSpool } from './spool';
import { openCaptureStore, type CaptureStore } from './store';

// The capture service (capture and snapshot design §4.2, §4.5, §5 and §8; WP 13.20d). It takes the router's records
// (13.20b) and the hook's spool lines (13.20c), redacts each before anything is stored or logged (§5.1), and joins them
// by request id within one site, in that site's own store (§5.3). Each site's mode is personal, kept in its store:
// `http` by default, a branch site its main site's, `full` only where the app side can record. Modes go to the router
// (13.20b's wrapper re-sends them to every worker it starts) and to the hook (`useCaptureModes`). Retention runs at
// start and every 10 minutes. `sites` attaches its router and what it knows of each site; capture imports no applet.

type ListParams = ParamsOf<typeof CORE_METHODS, 'capture.requests.list'>;
type ModeParams = ParamsOf<typeof CORE_METHODS, 'capture.mode.set'>;
type ExportParams = ParamsOf<typeof CORE_METHODS, 'capture.export'>;
type FindingQuery = { siteId: string; requestIds?: string[]; since?: string; until?: string };
/** A step's records for a finding: whether more matched than were copied, and how many failed their schema. */
export interface FindingRecords {
  requests: CapturedRequest[];
  truncated: boolean;
  invalid: number;
}

/** The router's end that capture needs (the sites applet's router wrapper). */
export interface CaptureRouter {
  setCapture(sites: readonly CaptureSite[], bodyBytes: number): void;
  onCaptured(listener: (batch: Omit<CaptureBatch, 'seq'>) => void): void;
}

/** What only `sites` knows about a site. */
export interface CaptureSites {
  /** Its router names. */
  hosts(site: SiteRecord): string[];
  /** Why its app side can't record, or null when it can (laravelSupport covers the Composer facts). */
  appSupport(site: SiteRecord): Promise<CaptureAppUnsupportedReason | null>;
  /** Restarts its running PHP processes, which then start with or without the hook as its mode says. */
  restartPhp(siteId: string): Promise<void>;
}

export interface CaptureService {
  attach(router: CaptureRouter, sites: CaptureSites): void;
  /** Sends every site's mode to the router; clears a site's cached package manifest when its root moved. */
  sync(): void;
  /** A removed site: its store closes and its folder goes. */
  forget(siteId: string): void;
  list(params: ListParams): Promise<CapturedRequestPage>;
  get(requestId: string): Promise<CapturedRequest>;
  clear(siteId: string): Promise<void>;
  mode(siteId: string): Promise<CaptureModeState>;
  setMode(params: ModeParams): Promise<void>;
  exportRequests(params: ExportParams): Promise<{ file: string }>;
  /** The joined, redacted records of a step (§8.3): by ids, or a site and a time window; at most 200. */
  forFinding(query: FindingQuery, signal: AbortSignal): Promise<FindingRecords>;
  /** Stores what came in, and reads the spools (`now` for the spool's clock). The timer calls it every 250 ms. */
  drain(now?: number): Promise<void>;
  /** Retention (§5.3): too old, then past a site's caps, then past all sites' 1 GiB; and folders of sites now gone. */
  sweep(now?: number): void;
  close(): void;
}

const SITE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const DRAIN_MS = 250;
const SWEEP_MS = 10 * 60_000;
const SECRETS_MS = 30_000;
const EVENT_MS = 250;
const RECORDS_PER_SITE = 10_000;
const ALL_SITES_BYTES = 1024 * 1024 * 1024;
/**
 * Router records waiting to be stored, and the body bytes they hold: past either, a record is counted as dropped. The
 * worker's batch counts as taken once queued here, so this, not the worker, bounds what waits for the core.
 */
const INCOMING_MAX = 10_000;
const INCOMING_MAX_BYTES = 32 * 1024 * 1024;
/** How much redacted text is written before the drain yields to the event loop. */
const YIELD_BYTES = 1024 * 1024;
const pause = () => new Promise<void>((resolve) => setImmediate(resolve));
const isRealFolder = (dir: string): boolean => {
  try {
    return lstatSync(dir).isDirectory();
  } catch {
    // Gone meanwhile.
    return false;
  }
};
const ENV_MAX_BYTES = 1024 * 1024;

const services = new WeakMap<CoreServices, CaptureService>();

export function captureService(core: CoreServices): CaptureService {
  let service = services.get(core);
  if (service === undefined) {
    service = createCaptureService(core);
    services.set(core, service);
  }
  return service;
}

function notFound(what: string): never {
  throw suiteError('NOT_FOUND', what);
}

/** `run`'s answer, or its throw, as a promise: the RPC methods that need no I/O still reject rather than throw. */
const settled = <T>(run: () => T): Promise<T> => Promise.resolve().then(run);

function createCaptureService(core: CoreServices): CaptureService {
  const { store, paths, events, logger } = core;
  const stores = new Map<string, CaptureStore>();
  const secrets = new Map<string, { at: number; values: string[] }>();
  const added = new Map<string, { count: number; dropped: number; throttle: Throttle<null> }>();
  let router: CaptureRouter | null = null;
  let sites: CaptureSites | null = null;
  let incoming: RouterRecord[] = [];
  let incomingBytes = 0;
  let incomingDropped = new Map<string, number>();
  let draining: Promise<void> | null = null;
  let closed = false;
  let sent = '';

  const settings = () => store.settings.get();
  const slowMs = () => settings()['code.lens.slowQueryMs'];
  const siteDir = (siteId: string) => captureSiteDir(paths.dataDir, siteId);
  const recordOf = (siteId: string): SiteRecord | null =>
    SITE_ID.test(siteId) ? (store.sites.get(siteId) ?? null) : null;
  const siteOf = (siteId: string): SiteRecord => recordOf(siteId) ?? notFound(`No site ${siteId}`);
  function storeOf(site: SiteRecord): CaptureStore {
    if (closed) throw suiteError('INTERNAL', 'The capture service is closed');
    let opened = stores.get(site.id);
    if (opened === undefined) {
      opened = openCaptureStore(siteDir(site.id), site.id);
      stores.set(site.id, opened);
    }
    return opened;
  }

  /** The site's own secrets (§5.1): its `.env` values under secret-looking keys, in memory only, read every 30 s. */
  async function secretsOf(site: SiteRecord): Promise<string[]> {
    const cached = secrets.get(site.id);
    if (cached !== undefined && Date.now() - cached.at < SECRETS_MS) return cached.values;
    const text = await readTextNoFollow(path.join(site.rootPath, '.env'), ENV_MAX_BYTES).catch(() => null);
    const values = text === null ? [] : envSecrets(text);
    secrets.set(site.id, { at: Date.now(), values });
    return values;
  }

  /** The site's mode: its own, else its main site's for a branch site, else `http`. */
  function modeOf(site: SiteRecord, depth = 0): CaptureMode {
    const own = storeOf(site).meta('mode') as CaptureMode | null;
    if (own !== null) return own;
    const main = site.branch?.mainSiteId;
    const parent = main !== undefined && main !== site.id && depth < 2 ? recordOf(main) : null;
    return parent === null ? 'http' : modeOf(parent, depth + 1);
  }
  const reasonOf = async (site: SiteRecord): Promise<CaptureAppUnsupportedReason | null> =>
    sites === null ? 'notRunHere' : sites.appSupport(site);
  /** The mode the hook works by: `full` only while the app side can record. */
  async function hookMode(site: SiteRecord): Promise<CaptureMode> {
    const mode = modeOf(site);
    return mode === 'full' && (await reasonOf(site)) !== null ? 'http' : mode;
  }
  useCaptureModes(core, (siteId) => {
    const site = recordOf(siteId);
    return site === null ? 'http' : hookMode(site);
  });

  function sync(): void {
    const list: CaptureSite[] = [];
    for (const site of store.sites.list()) {
      if (!SITE_ID.test(site.id)) continue;
      const siteStore = storeOf(site);
      const root = siteStore.meta('root');
      if (root !== site.rootPath) {
        // Laravel's package manifest is the old folder's: the hook builds it again.
        if (root !== null)
          for (const cache of ['packages.php', 'services.php'])
            rmSync(path.join(siteDir(site.id), cache), { force: true });
        siteStore.setMeta('root', site.rootPath);
      }
      list.push({ siteId: site.id, hosts: sites?.hosts(site) ?? [], mode: modeOf(site) });
    }
    const bodyBytes = settings()['capture.bodyKiB'] * 1024;
    const next = JSON.stringify([list, bodyBytes]);
    if (router === null || next === sent) return;
    sent = next;
    router.setCapture(list, bodyBytes);
  }

  function notify(siteId: string, count: number, dropped: number): void {
    if (count === 0 && dropped === 0) return;
    let entry = added.get(siteId);
    if (entry === undefined) {
      const created = {
        count: 0,
        dropped: 0,
        throttle: createThrottle<null>(EVENT_MS, () => {
          events.broadcast('capture.requests.added', {
            siteId,
            count: created.count,
            dropped: created.dropped,
          });
          created.count = 0;
          created.dropped = 0;
        }),
      };
      entry = created;
      added.set(siteId, entry);
    }
    entry.count += count;
    entry.dropped += dropped;
    entry.throttle.push(null);
  }

  /** The site's record and store, unless the service closed or the site went while a drain awaited. */
  const live = (siteId: string): { site: SiteRecord; siteStore: CaptureStore } | null => {
    const site = closed ? null : recordOf(siteId);
    return site === null ? null : { site, siteStore: storeOf(site) };
  };

  /** A start time within the retention window around now, so a record dated in the future still expires (§5.3). */
  const clampedStart = (startedAt: string): string => {
    const now = Date.now();
    const at = Math.min(
      Math.max(Date.parse(startedAt), now - settings()['capture.retentionHours'] * 3_600_000),
      now,
    );
    return new Date(at).toISOString();
  };

  /**
   * Writes `entries` a slice at a time, yielding to the event loop after about 1 MiB of redacted text, so a large batch
   * never blocks the core's RPC for long. `bytesOf` measures an entry before it is redacted.
   */
  async function writeInSlices<T>(
    siteId: string,
    items: readonly T[],
    bytesOf: (item: T) => number,
    redact: (item: T, values: string[]) => { requestId: string; http?: HttpPart; app?: AppPart } | null,
  ): Promise<number> {
    let written = 0;
    let slice: { requestId: string; http?: HttpPart; app?: AppPart }[] = [];
    let bytes = 0;
    const values = await secretsOf(recordOf(siteId) ?? notFound(siteId));
    const flush = async () => {
      const target = live(siteId);
      if (target === null) return false;
      target.siteStore.write(slice);
      written += slice.length;
      slice = [];
      bytes = 0;
      await pause();
      return true;
    };
    for (const item of items) {
      const entry = redact(item, values);
      if (entry !== null) slice.push(entry);
      bytes += bytesOf(item);
      if (bytes >= YIELD_BYTES && !(await flush())) return written;
    }
    if (slice.length > 0) await flush();
    return written;
  }

  async function storeRouterRecords(): Promise<void> {
    const batch = incoming;
    const droppedBy = incomingDropped;
    incoming = [];
    incomingBytes = 0;
    incomingDropped = new Map();
    const bySite = new Map<string, RouterRecord[]>();
    for (const record of batch) {
      const list = bySite.get(record.siteId);
      if (list === undefined) bySite.set(record.siteId, [record]);
      else list.push(record);
    }
    for (const siteId of new Set([...bySite.keys(), ...droppedBy.keys()])) {
      // Records name a site only as the router was told: an id no site has is never stored.
      if (live(siteId) === null) continue;
      const records = bySite.get(siteId) ?? [];
      const written = await writeInSlices(siteId, records, recordBytes, (record, values) => {
        const http = httpPart(record, values);
        return { requestId: record.requestId, http: { ...http, startedAt: clampedStart(http.startedAt) } };
      });
      const dropped = droppedBy.get(siteId) ?? 0;
      const target = live(siteId);
      if (target === null) continue;
      if (dropped > 0) target.siteStore.addDropped(dropped);
      notify(siteId, written, dropped);
    }
  }

  async function readSpools(now: number): Promise<void> {
    for (const site of store.sites.list()) {
      if (!SITE_ID.test(site.id) || closed) continue;
      const read = await sweepSpool(siteDir(site.id), { now });
      if (read.records.length === 0 && read.dropped === 0) continue;
      if (live(site.id) === null) continue;
      const written = await writeInSlices(
        site.id,
        read.records,
        (line) => JSON.stringify(line).length,
        (line, values) => {
          const app = appPart(line, values);
          return app === null
            ? null
            : { requestId: line.requestId, app: { ...app, startedAt: clampedStart(app.startedAt) } };
        },
      );
      const dropped = read.dropped + read.records.length - written;
      const target = live(site.id);
      if (target === null) continue;
      if (dropped > 0) target.siteStore.addDropped(dropped);
      notify(site.id, written, dropped);
    }
  }

  function drain(now = Date.now()): Promise<void> {
    draining ??= (async () => {
      try {
        await storeRouterRecords();
        await readSpools(now);
      } catch (error) {
        // Only the code: a record's content never reaches a log.
        logger.warn('Storing captured requests failed', {
          code: (error as { code?: unknown } | null)?.code ?? null,
        });
      } finally {
        draining = null;
      }
    })();
    return draining;
  }

  function sweep(now = Date.now()): void {
    if (closed) return;
    try {
      sweepAll(now);
    } catch (error) {
      // A folder removed under it, say: the next sweep tries again.
      logger.warn('Sweeping captured requests failed', {
        code: (error as { code?: unknown } | null)?.code ?? null,
      });
    }
  }

  function sweepAll(now: number): void {
    const s = settings();
    const before = now - s['capture.retentionHours'] * 3_600_000;
    const known = new Set<string>();
    for (const site of store.sites.list()) {
      if (!SITE_ID.test(site.id)) continue;
      known.add(site.id);
      storeOf(site).sweep({
        before,
        maxRecords: RECORDS_PER_SITE,
        maxBytes: s['capture.siteMiB'] * 1024 * 1024,
      });
    }
    // All sites together: the oldest records of any site go first.
    const open = [...stores.values()];
    let total = open.reduce((sum, each) => sum + each.bytes(), 0);
    for (let round = 0; total > ALL_SITES_BYTES && round < 10_000; round += 1) {
      const oldest = open
        .map((each) => ({ each, at: each.oldest() }))
        .filter((entry): entry is { each: CaptureStore; at: number } => entry.at !== null)
        .sort((a, b) => a.at - b.at)[0];
      if (oldest === undefined) break;
      oldest.each.dropOldest(50);
      total = open.reduce((sum, each) => sum + each.bytes(), 0);
    }
    // Folders of sites removed while no core ran.
    const root = path.join(paths.dataDir, 'capture', 'sites');
    for (const name of (() => {
      try {
        return readdirSync(root);
      } catch {
        return [];
      }
    })())
      if (SITE_ID.test(name) && !known.has(name) && isRealFolder(path.join(root, name))) forget(name);
  }

  function forget(siteId: string): void {
    if (!SITE_ID.test(siteId)) return;
    stores.get(siteId)?.close();
    stores.delete(siteId);
    secrets.delete(siteId);
    added.get(siteId)?.throttle.cancel();
    added.delete(siteId);
    const dir = siteDir(siteId);
    if (isRealFolder(dir)) rmSync(dir, { recursive: true, force: true });
  }

  /** A record as it leaves the core: valid against the contract (which checks the credential headers), or none. */
  function checked(request: CapturedRequest | null): CapturedRequest | null {
    if (request === null) return null;
    const valid = CapturedRequestSchema.safeParse(request);
    if (!valid.success) logger.warn('A captured request failed its schema', { requestId: request.requestId });
    return valid.success ? valid.data : null;
  }

  function find(requestId: string): CapturedRequest | null {
    if (!CAPTURED_REQUEST_ID_PATTERN.test(requestId)) return null;
    for (const site of store.sites.list()) {
      if (!SITE_ID.test(site.id)) continue;
      const found = storeOf(site).get(requestId, slowMs());
      if (found !== null) return checked(found);
    }
    return null;
  }

  const drainTimer = setInterval(() => void drain(), DRAIN_MS);
  const sweepTimer = setInterval(() => sweep(), SWEEP_MS);
  drainTimer.unref?.();
  sweepTimer.unref?.();

  const service: CaptureService = {
    attach(nextRouter, nextSites) {
      router = nextRouter;
      sites = nextSites;
      sent = '';
      router.onCaptured(({ records, dropped }) => {
        // Kept quick and never throwing: the worker waits for this to return before its next batch.
        for (const [siteId, count] of Object.entries(dropped))
          incomingDropped.set(siteId, (incomingDropped.get(siteId) ?? 0) + count);
        for (const record of records) {
          const bytes = recordBytes(record);
          if (incoming.length < INCOMING_MAX && incomingBytes + bytes <= INCOMING_MAX_BYTES) {
            incoming.push(record);
            incomingBytes += bytes;
          } else incomingDropped.set(record.siteId, (incomingDropped.get(record.siteId) ?? 0) + 1);
        }
      });
      sync();
      sweep();
    },
    sync,
    forget,
    drain,
    sweep,

    list: (params) =>
      settled(() => {
        const siteStore = storeOf(siteOf(params.siteId));
        return { ...siteStore.list(params, slowMs()), dropped: siteStore.dropped() };
      }),

    get: (requestId) => settled(() => find(requestId) ?? notFound(`No captured request ${requestId}`)),

    clear: (siteId) => settled(() => storeOf(siteOf(siteId)).clear()),

    async mode(siteId) {
      const site = siteOf(siteId);
      const reason = await reasonOf(site);
      return { mode: modeOf(site), appSupported: reason === null, reason };
    },

    async setMode(params) {
      const site = siteOf(params.siteId);
      if (params.mode === 'full') {
        const reason = await reasonOf(site);
        if (reason !== null)
          throw suiteError('INVALID_INPUT', `${site.name}’s app side can’t record (${reason})`, {
            data: { reason: 'appUnsupported' },
          });
      }
      // The site, and its branch sites that take its mode: each restarts its PHP only when its hook turns on or off.
      const affected = [
        site,
        ...store.sites
          .list()
          .filter(
            (other) => other.branch?.mainSiteId === site.id && other.id !== site.id && SITE_ID.test(other.id),
          )
          .filter((other) => storeOf(other).meta('mode') === null),
      ];
      const before = await Promise.all(affected.map(async (each) => (await hookMode(each)) === 'full'));
      storeOf(site).setMeta('mode', params.mode);
      sync();
      for (const [at, each] of affected.entries())
        if (before[at] !== ((await hookMode(each)) === 'full')) await sites?.restartPhp(each.id);
    },

    async exportRequests({ requestIds, path: folder }) {
      const real = await pathGrantsOf(core).require(folder, 'folder');
      const requests = requestIds.map(
        (requestId) => find(requestId) ?? notFound(`No captured request ${requestId}`),
      );
      const slug = recordOf(requests[0]!.siteId)?.slug ?? 'site';
      const stamp = new Date().toISOString().replace(/\..*$/, '').replaceAll(':', '-');
      const file = path.join(real, `${slug}-requests-${stamp}.ndjson`);
      await writeFile(file, requests.map((request) => `${JSON.stringify(request)}\n`).join(''), {
        flag: 'wx',
        mode: 0o600,
      });
      return { file };
    },

    forFinding: (query, signal) =>
      settled(() => {
        signal.throwIfAborted();
        const site = siteOf(query.siteId);
        const siteStore = storeOf(site);
        // Records that fail their schema are left out, and counted (WP 14.14a): a finding says how many.
        let invalid = 0;
        const copied = (requestIds: readonly string[]): CapturedRequest[] =>
          requestIds.flatMap((requestId) => {
            const found = siteStore.get(requestId, slowMs());
            if (found === null) return [];
            const valid = checked(found);
            if (valid === null) invalid++;
            return valid ?? [];
          });
        if (query.requestIds !== undefined) {
          const requests = copied(query.requestIds.slice(0, CAPTURE_PAGE_MAX));
          return { requests, truncated: query.requestIds.length > CAPTURE_PAGE_MAX, invalid };
        }
        const page = siteStore.list(
          {
            ...(query.since === undefined ? {} : { since: query.since }),
            ...(query.until === undefined ? {} : { until: query.until }),
            filter: { hideAssets: false },
            limit: CAPTURE_PAGE_MAX,
          },
          slowMs(),
        );
        const requests = copied(page.items.map((item) => item.requestId));
        return { requests, truncated: page.next !== null, invalid };
      }),

    close() {
      closed = true;
      clearInterval(drainTimer);
      clearInterval(sweepTimer);
      for (const entry of added.values()) entry.throttle.cancel();
      for (const each of stores.values()) each.close();
      stores.clear();
      services.delete(core);
    },
  };
  return service;
}
