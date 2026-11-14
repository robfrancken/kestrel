import {
  isSuiteError,
  type MonitorLogEntry,
  type MonitorLogKind,
  type MonitorSampleValue,
  type Settings,
} from '@suite/contracts';
import type { SshSession } from '@suite/ssh';

import type { EolRead } from '#core/eol';
import type { RootReads } from '#core/servers/root-reads';
import type { ServerApp } from '#core/servers/server-apps';
import type { Logger } from '#core/services';
import type { MonitorServerPrefs } from '#core/store/types';
import type { HardeningContext } from './hardening';
import { healthSample, type HealthCounters } from './health';
import { diskForecasts } from './forecast';
import type { ProjectSiteCheck } from './projects';
import type { RuleFacts } from './rules';
import { releaseChanged } from './scans';
import type { CheckKind } from './scheduler';
import type { LogPipeline, ParsedEntry, ParserCarry } from '#core/logs';
import type { HardeningApp, HardeningRead } from './remote/hardening';
import type { AccessRead, LogChunk, MonitorRemote, WatcherRead } from './seams';
import { readSecurity } from './security';
import { nextSiteStates, parseSiteStates, parseSiteTargets, siteKey, siteP95, siteTargets } from './sites';
import type { DiscoveredLogSource, ErrorSighting, MonitorStore, NewLogEntry, StoredLogSource } from './store';

// Monitor applet design §4.4–§4.5: one Server's checks over one session. Each reads through the remote, parses log
// text through the pipeline in slices of at most 2,000 lines (yielding between them, MON-19), writes everything a
// check found in one transaction, and returns what the rules read. Only `level >= 4` lines and stored 5xx access
// lines are fingerprinted.

const MIB = 1024 * 1024;
const SLICE_LINES = 2000;
const DAY_MS = 86_400_000;
/** {brand}'s own logins: an accepted login for the watched login this close to a session the core opened (§4.11). */
const OWN_LOGIN_MS = 5000;
const APP_KINDS: ReadonlySet<MonitorLogKind> = new Set(['laravel', 'phpFpm']);
const LOGIN_ADDRESSES_MAX = 1000;
/** The watcher keeps a week of samples: a Server the app never sampled backfills that much. */
const WATCHER_KEEPS_SECONDS = 7 * 86_400;

/** What the service keeps in memory for a watched Server between checks. */
export interface ServerRuntime {
  serverId: string;
  name: string;
  store: MonitorStore;
  access: AccessRead | null;
  counters: HealthCounters | null;
  carries: Map<string, ParserCarry | null>;
  appRoots: Map<string, string | null>;
  knownUnits: Set<string>;
  memoryLow: number;
  /** When the core opened this Server's sessions (epoch ms), to tell its own logins apart. */
  sessionOpens: number[];
}

export interface CheckDeps {
  remote: MonitorRemote;
  pipeline: LogPipeline;
  /** End of life (WP 16.12): what the Server runs and where each came from. */
  readEol: (session: SshSession, signal: AbortSignal) => Promise<EolRead>;
  /** Hardening and certificates (WP 16.13): the read, and what the Server record and its Projects add. */
  readHardening: (
    session: SshSession,
    root: RootReads | null,
    apps: readonly HardeningApp[],
    signal: AbortSignal,
  ) => Promise<HardeningRead>;
  hardeningContext: (serverId: string) => Promise<Pick<HardeningContext, 'environment' | 'expectedPorts'>>;
  logger: Pick<Logger, 'warn'>;
  now: () => number;
  /** Lets other work run between slices. */
  yieldTo: () => Promise<void>;
  apps: (serverId: string) => Promise<ServerApp[]>;
  /** The site checks the Server's linked Projects set (`monitor.checks`): read with discovery, not every cycle. */
  siteChecks: (serverId: string) => Promise<ProjectSiteCheck[]>;
}

export interface CheckInput {
  kinds: readonly CheckKind[];
  session: SshSession;
  prefs: MonitorServerPrefs;
  settings: Settings;
  shown: boolean;
  signal: AbortSignal;
}

/**
 * What the checks found for the rules; whether it must stay quiet (a backfill); the lines stored, for windows that
 * follow them; the cycle's health sample, for windows that show the Server; whether discovery found a new live
 * release (its lockfiles are scanned again); and, with the access read, the monitor watcher (Phase 3), whose samples
 * are stored already and whose alerts the service takes before the rules.
 */
export type CheckFacts = Omit<RuleFacts, 'serverName' | 'now' | 'unreachableChecks' | 'hostKeyChanged'> & {
  backfill: boolean;
  entries: MonitorLogEntry[];
  sample: MonitorSampleValue[] | null;
  releaseChanged?: boolean;
  watcher?: WatcherRead;
};

/** A file source the user added, as discovery would list it: read as the login, masked by shape. */
export const addedSource = (added: MonitorServerPrefs['addedSources'][number]): DiscoveredLogSource => ({
  id: added.id,
  kind: added.kind,
  origin: 'file',
  label: added.path.split('/').pop() || added.path,
  locator: added.path,
  root: false,
  available: true,
  reason: null,
  maskedBy: 'shape',
});

/** Text split into slices of at most `lines` lines, each ending at a line break but the last. */
function slices(text: string, lines: number): string[] {
  const result: string[] = [];
  let start = 0;
  while (start < text.length) {
    let end = start;
    for (let n = 0; n < lines && end !== -1; n++) end = text.indexOf('\n', end + (n === 0 ? 0 : 1));
    if (end === -1) {
      result.push(text.slice(start));
      break;
    }
    result.push(text.slice(start, end + 1));
    start = end + 1;
  }
  return result;
}

const percentile = (sorted: readonly number[], p: number): number | null =>
  sorted.length === 0 ? null : (sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? null);

export async function runChecks(rt: ServerRuntime, input: CheckInput, deps: CheckDeps): Promise<CheckFacts> {
  const { remote } = deps;
  const { session, prefs, settings, signal } = input;
  const facts: CheckFacts = { backfill: false, entries: [], sample: null };
  const kinds = new Set(input.kinds);

  if (kinds.has('access') || rt.access === null) {
    rt.access = await remote.access(session, signal);
    rt.store.setFact('access', rt.access, deps.now());
    const watcher = await readWatcher(rt, session, signal, deps);
    if (watcher) facts.watcher = watcher;
  }
  const access = rt.access;

  // A scan reads the live releases discovery found: before discovery ever ran, it runs first.
  if (kinds.has('discovery') || (kinds.has('scan') && rt.store.fact('releases') === null)) {
    const read = await remote.discover(session, await deps.apps(rt.serverId), signal);
    facts.releaseChanged = releaseChanged(rt.store.fact('releases'), read.releases);
    const added = prefs.addedSources.map(addedSource);
    rt.store.transaction(() => {
      rt.store.syncSources(
        read.sources,
        added.map((s) => s.id),
      );
      for (const source of added) rt.store.putSource(source);
      rt.store.setFact('releases', read.releases, deps.now());
    });
    rt.store.setFact('siteTargets', siteTargets(read.sites, await deps.siteChecks(rt.serverId)), deps.now());
    rt.appRoots = new Map(read.sources.map((s) => [s.id, s.appRoot]));
    rt.knownUnits = new Set(read.knownUnits);
  }

  if (kinds.has('updates') && (access.family === 'apt' || access.family === 'dnf')) {
    const read = await remote.updates(session, access.family, access, signal);
    const now = deps.now();
    const { family, listsUpdatedAt, held, removals, kernel, needsRestart, unattended, copyCommand } = read;
    const checkedAt = new Date(now).toISOString();
    const rest = {
      family,
      checkedAt,
      listsUpdatedAt,
      held,
      removals,
      kernel,
      needsRestart,
      unattended,
      copyCommand,
    };
    const pending = rt.store.transaction(() => {
      const stored = rt.store.writeUpdates(read.pending, now);
      rt.store.setFact('updates', rest, now);
      return stored;
    });
    facts.updates = { pending, kernel: read.kernel };
    // Phase 2's reads, with the packages they change with (§4.7, §4.8).
    await readSecurity(rt, { session, access, signal }, deps);
  }

  if (kinds.has('cycle') || kinds.has('logs')) {
    const sources = rt.store.sources().filter((s) => s.available && !prefs.disabledSources.includes(s.id));
    // A cycle asks the sites too; a logs-only read doesn't.
    const targets = kinds.has('cycle') ? parseSiteTargets(rt.store.fact('siteTargets')?.value) : [];
    const read = await remote.cycle(
      {
        session,
        access,
        sources: sources.map((s) => ({ source: s, cursor: s.cursor })),
        budgetBytes: input.shown || kinds.has('logs') ? 4 * MIB : MIB,
        pinned: prefs.pinnedUnits,
        sites: targets,
      },
      signal,
    );
    const now = deps.now();
    const byId = new Map(sources.map((s) => [s.id, s]));
    const parsed = await parseChunks(rt, read.chunks, byId, read.health.offsetMinutes, settings, deps);
    const sample = kinds.has('cycle') ? healthSample(read.health, rt.counters) : null;

    const newGroups: NonNullable<CheckFacts['errors']>['newGroups'][number][] = [];
    rt.store.transaction(() => {
      for (const { sighting, entry, chunk, source } of parsed.errors) {
        const recorded = rt.store.recordError(sighting);
        entry.groupKey = sighting.key;
        if (recorded.isNew && !chunk.backfill)
          newGroups.push({
            groupId: recorded.groupId,
            source: source.label,
            appSource: APP_KINDS.has(source.kind),
          });
      }
      facts.entries = rt.store.appendEntries(parsed.entries);
      for (const chunk of read.chunks)
        rt.store.setCursor(chunk.sourceId, chunk.cursor, now, chunk.skippedBytes);
      // A source the cycle couldn't read stops being read, its cursor kept, until discovery lists it readable again.
      for (const { sourceId, reason } of read.unavailable ?? []) {
        const source = byId.get(sourceId);
        if (!source) continue;
        const { id, kind, origin, label, locator, root, maskedBy } = source;
        rt.store.putSource({ id, kind, origin, label, locator, root, maskedBy, available: false, reason });
      }
      const seconds = Math.floor(now / 1000);
      const sites = (read.sites ?? []).flatMap((answer): MonitorSampleValue[] => [
        { metric: 'site.status', series: siteKey(answer), value: answer.status },
        { metric: 'site.ms', series: siteKey(answer), value: answer.ms },
      ]);
      rt.store.writeSamples(seconds, [...parsed.metrics, ...(sample?.values ?? []), ...sites]);
      if (sample) {
        const pinned = new Set(prefs.pinnedUnits);
        rt.store.writeServices(
          read.services.map((service) => ({
            ...service,
            watched: rt.knownUnits.has(service.id) || pinned.has(service.id) || service.state === 'failed',
            logSourceIds: sources
              .filter((s) => s.origin === 'journal' && s.locator === service.id)
              .map((s) => s.id),
          })),
          now,
        );
        const h = read.health;
        rt.store.setFact(
          'health',
          {
            kernel: h.kernel,
            uptimeSeconds: h.uptimeSeconds,
            latest: sample.latest,
            facts: {
              cores: h.cores ?? 0,
              memoryBytes: h.memoryBytes ?? 0,
              virtualization: h.virtualization,
              timeSynced: h.timeSynced,
              clockSkewSeconds: Math.round((h.serverTime - now) / 1000),
            },
            disks: h.disks,
            topProcesses: h.topProcesses,
            rebooted: sample.rebooted,
          },
          now,
        );
      }
    });

    facts.backfill = read.chunks.some((c) => c.backfill);
    const { last5, median5 } = rt.store.errorRate(now);
    facts.errors = { last5, median5, newGroups };
    facts.newLogins = newLogins(rt, parsed.logins, settings, now);
    if (sample) {
      facts.sample = sample.values;
      rt.counters = sample.counters;
      const low =
        sample.latest.memPct !== null &&
        sample.latest.memPct >= 100 - settings['monitor.rules'].memory.availablePct;
      rt.memoryLow = low ? rt.memoryLow + 1 : 0;
      facts.services = rt.store.services();
      facts.disks = read.health.disks;
      facts.memoryLowSamples = rt.memoryLow;
      facts.forecasts = diskForecasts(rt.store, Math.floor(now / 1000));
    }
    if (kinds.has('cycle')) {
      const states = nextSiteStates(
        targets,
        parseSiteStates(rt.store.fact('siteStates')?.value),
        read.sites ?? [],
        now,
      );
      rt.store.setFact('siteStates', Object.fromEntries(states), now);
      const minutes = settings['monitor.rules'].siteSlow.minutes;
      facts.sites = [...states].map(([key, state]) => ({
        key,
        status: state.status,
        bad: state.bad,
        p95Ms: siteP95(rt.store, key, now, minutes),
      }));
    }
  }
  return facts;
}

/**
 * The monitor watcher (§4.10, WP 16.20), on connect: its samples newer than the app's newest go in beside them. A read
 * that fails keeps nothing and never fails the check: its code is logged, never its output.
 */
async function readWatcher(
  rt: ServerRuntime,
  session: SshSession,
  signal: AbortSignal,
  deps: CheckDeps,
): Promise<WatcherRead | null> {
  const since = rt.store.latestSampleAt() ?? Math.floor(deps.now() / 1000) - WATCHER_KEEPS_SECONDS;
  try {
    const read = await deps.remote.watcher(session, since, signal);
    rt.store.backfillSamples(read.samples);
    return read;
  } catch (error) {
    if (signal.aborted) throw error;
    const code = isSuiteError(error) ? error.code : 'INTERNAL';
    deps.logger.warn('A monitor read failed', { serverId: rt.serverId, read: 'watcher', code });
    return null;
  }
}

interface Parsed {
  entries: NewLogEntry[];
  errors: { sighting: ErrorSighting; entry: NewLogEntry; chunk: LogChunk; source: StoredLogSource }[];
  metrics: MonitorSampleValue[];
  logins: { user: string; address: string; at: number }[];
}

/** Parses, redacts and fingerprints each chunk in slices, keeping each source's carry for the next cycle. */
async function parseChunks(
  rt: ServerRuntime,
  chunks: readonly LogChunk[],
  sources: ReadonlyMap<string, StoredLogSource>,
  offsetMinutes: number,
  settings: Settings,
  deps: CheckDeps,
): Promise<Parsed> {
  const parsed: Parsed = { entries: [], errors: [], metrics: [], logins: [] };
  const now = deps.now();
  const readAt = new Date(now).toISOString();
  const keep = settings['monitor.logs.accessLines'];
  // A source with an entry still open and nothing new this cycle: an empty text ends the entry (logs/types.ts).
  const quiet = [...rt.carries.entries()]
    .filter(([id, carry]) => carry !== null && !chunks.some((c) => c.sourceId === id))
    .map(([sourceId]): LogChunk => ({
      sourceId,
      text: '',
      cursor: undefined,
      skippedBytes: 0,
      backfill: false,
    }));
  for (const chunk of [...chunks, ...quiet]) {
    const source = sources.get(chunk.sourceId);
    if (!source) {
      rt.carries.delete(chunk.sourceId);
      continue;
    }
    const appRoot = rt.appRoots.get(source.id) ?? null;
    const http = { requests: 0, c4: 0, c5: 0, seconds: [] as number[] };
    let carry = rt.carries.get(source.id) ?? null;
    for (const text of chunk.text === '' ? [''] : slices(chunk.text, SLICE_LINES)) {
      const result = deps.pipeline.parse(source.kind, text, carry, {
        readAt,
        offsetMinutes,
        appRoot,
        image: null,
      });
      carry = result.carry;
      for (const raw of result.entries) {
        const entry = deps.pipeline.redact(raw, source.kind);
        if (entry.access) {
          http.requests += 1;
          if (entry.access.status >= 500) http.c5 += 1;
          else if (entry.access.status >= 400) http.c4 += 1;
          if (entry.access.seconds !== null) http.seconds.push(entry.access.seconds);
          if (!storesAccessLine(entry, keep)) continue;
        }
        const at = Date.parse(entry.at);
        const when = Number.isNaN(at) ? now : at;
        if (entry.ssh?.outcome === 'accepted')
          parsed.logins.push({ user: entry.ssh.user, address: entry.ssh.address, at: when });
        const stored: NewLogEntry = {
          at: when,
          approx: entry.approx || Number.isNaN(at),
          sourceId: source.id,
          level: entry.level,
          message: entry.message,
          detail: entry.detail,
          groupKey: null,
          release: null,
        };
        parsed.entries.push(stored);
        const fingerprinted = entry.level >= 4 || (entry.access?.status ?? 0) >= 500;
        const fingerprint = fingerprinted ? deps.pipeline.fingerprint(entry, source.kind, appRoot) : null;
        if (fingerprint) {
          stored.release = fingerprint.release;
          parsed.errors.push({
            sighting: {
              key: fingerprint.key,
              kind: source.kind,
              level: entry.level,
              title: fingerprint.title,
              culprit: fingerprint.culprit,
              release: fingerprint.release,
              at: stored.at,
              sample: { sourceId: source.id, message: stored.message, detail: stored.detail },
            },
            entry: stored,
            chunk,
            source,
          });
        }
      }
      await deps.yieldTo();
    }
    rt.carries.set(source.id, carry);
    if (http.requests > 0) {
      const sorted = http.seconds.sort((a, b) => a - b);
      const series = source.id;
      parsed.metrics.push(
        { metric: 'http.requests', series, value: http.requests },
        { metric: 'http.4xx', series, value: http.c4 },
        { metric: 'http.5xx', series, value: http.c5 },
      );
      const p50 = percentile(sorted, 0.5);
      const p95 = percentile(sorted, 0.95);
      if (p50 !== null) parsed.metrics.push({ metric: 'http.p50', series, value: p50 });
      if (p95 !== null) parsed.metrics.push({ metric: 'http.p95', series, value: p95 });
    }
  }
  parsed.metrics.push({
    metric: 'log.errors',
    series: null,
    value: parsed.entries.filter((e) => e.level >= 4).length,
  });
  return parsed;
}

/** monitor.logs.accessLines (D5): which access lines are stored; every line still counts in the metrics. */
function storesAccessLine(entry: ParsedEntry, keep: Settings['monitor.logs.accessLines']): boolean {
  const status = entry.access?.status ?? 0;
  if (keep === 'all') return true;
  if (keep === '4xx') return status >= 400;
  if (keep === 'errors') return status >= 500;
  return false;
}

/** Accepted logins from an address not seen in the rule's days, not the core's own; remembers every address. */
function newLogins(
  rt: ServerRuntime,
  logins: readonly { user: string; address: string; at: number }[],
  settings: Settings,
  now: number,
): { user: string; address: string }[] {
  if (logins.length === 0) return [];
  const stored = rt.store.fact('loginAddresses');
  const seen: Record<string, number> = {};
  const since = now - settings['monitor.rules'].newLoginAddress.days * DAY_MS;
  // Addresses seen within the rule's days, at most LOGIN_ADDRESSES_MAX of the newest.
  if (stored !== null && typeof stored.value === 'object' && stored.value !== null)
    for (const [address, at] of Object.entries(stored.value).sort(([, a], [, b]) => Number(b) - Number(a)))
      if (typeof at === 'number' && at >= since && Object.keys(seen).length < LOGIN_ADDRESSES_MAX)
        seen[address] = at;
  const own = (login: { user: string; at: number }): boolean =>
    login.user === rt.access?.login && rt.sessionOpens.some((t) => Math.abs(t - login.at) <= OWN_LOGIN_MS);
  const found: { user: string; address: string }[] = [];
  const known = stored !== null;
  for (const login of logins) {
    const last = typeof seen[login.address] === 'number' ? seen[login.address] : undefined;
    // The first logins a Server shows are what it looks like: they set the baseline, they don't alert.
    if (
      known &&
      !own(login) &&
      (last === undefined || last < since) &&
      !found.some((f) => f.address === login.address)
    )
      found.push({ user: login.user, address: login.address });
    seen[login.address] = Math.max(last ?? 0, login.at);
  }
  rt.store.setFact('loginAddresses', seen, now);
  return found;
}
