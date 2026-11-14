import {
  MONITOR_VULN_SEVERITIES,
  MONITOR_VULNS_PAGE_MAX,
  MonitorPackageSchema,
  SuiteErrorCodeSchema,
  isSuiteError,
  suiteError,
  type CORE_METHODS,
  type MonitorFeed,
  type MonitorFeedsStatus,
  type MonitorIgnore,
  type MonitorLocation,
  type MonitorPackage,
  type MonitorProjectIgnore,
  type MonitorScope,
  type MonitorVulnCounts,
  type MonitorVulnDetail,
  type MonitorVulnFinding,
  type ParsedParamsOf,
  type ResultOf,
  type Settings,
} from '@suite/contracts';

import type { EolFeed } from '#core/eol';
import { decodeCursor, encodeCursor, isRecord } from '../cursor';
import type { FeedsCache } from './cache';
import { groupMatches } from './dedupe';
import { diffFindings, type StoredFinding } from './diff';
import { feedOff, osvFeedOn, type OsvFeed, type OsvFeeds } from './feeds';
import { buildFinding, placeKey, type FixFacts, type FoundVuln, type ScannedPackage } from './findings';
import { matchRecord } from './match';
import { dumpOf, type Dumps } from './offline';
import { askedEcosystems } from './streams';
import { fetchRecords, packageFromKey, packageKey, type OsvClient } from './osv/client';
import type { OsvRecord } from './osv/schema';
import { rate } from './severity';
import type { LocalIgnore, VulnsStore } from './store';

// Monitor applet design §4.6 and §4.15 (WP 16.11): the vulnerability pipeline after the inventory. A scan (WP 16.10)
// hands over what it found; only public packages' (ecosystem, name, version) go further, merged into keys, to OSV's
// API or its dumps, and only while vulnerability data is on: off, a scan matches nothing and the last findings stay.
// Records are matched, deduped by alias, rated and given their fix, then diffed against the target's last scan. The
// findings and the ignores (this computer's, and the team's in the project file's `monitor` key) are what
// monitor.vulns.* answers.

type Methods = typeof CORE_METHODS;
type Params<M extends keyof Methods> = ParsedParamsOf<Methods, M>;
type Result<M extends keyof Methods> = ResultOf<Methods, M>;

/** A scan's target: a watched Server, or a Project's lockfiles. */
export type VulnTarget = { serverId: string } | { projectId: string };

/** A target's store: its findings and ignores, and its last inventory's check (WP 16.10's scans store). */
export interface TargetStore extends VulnsStore {
  /** The inventory's public packages were asked about at `at`. */
  markChecked(at: number): void;
}

export interface VulnTargets {
  /** A watched Server's store; NOT_FOUND otherwise. */
  server(serverId: string): TargetStore;
  servers(): { serverId: string; store: TargetStore }[];
  /** A Project's store; null before its first scan; NOT_FOUND for an unknown Project. */
  project(projectId: string): TargetStore | null;
  /** The Projects scanned here. */
  projects(): { projectId: string; store: TargetStore }[];
  /** The Project a Server is linked to, whose project file holds the team's ignores. */
  linkedProject(serverId: string): string | null;
  /** What tells whether a fix is within reach for the target: its pending updates, its Project's lockfiles. */
  fixFacts(target: VulnTarget): FixFacts;
  /** The project file's `monitor.ignore`; empty without a file or the key. */
  teamIgnores(projectId: string): Promise<MonitorProjectIgnore[]>;
  writeTeamIgnores(
    projectId: string,
    change: (ignores: MonitorProjectIgnore[]) => MonitorProjectIgnore[],
  ): Promise<void>;
}

/** An inventory row as the scan wrote it (WP 16.10). */
export interface InventoryRow {
  ecosystem: string;
  name: string;
  version: string;
  scope: MonitorScope;
  location: MonitorLocation;
  private: boolean;
}

/** The packages OSV is asked about for `pkg`: a RHEL package in each of its product's streams, else itself. */
const streamsOf = (pkg: MonitorPackage): MonitorPackage[] =>
  askedEcosystems(pkg.ecosystem).map((ecosystem) => ({ ...pkg, ecosystem }));

export interface VulnsDeps {
  /** Runs a step under its feed's own rule, ended with it (feeds.ts). */
  feeds: Pick<OsvFeeds, 'run'>;
  /** End-of-life data's feed (WP 16.12), whose status and refresh monitor.feeds.* answer too. */
  endOfLife: Pick<EolFeed, 'status' | 'refresh'>;
  cache: FeedsCache;
  client: OsvClient;
  dumps: Dumps;
  targets: VulnTargets;
  settings: () => Settings;
  now: () => number;
}

/** What a scan's matching gave: nothing when vulnerability data is off. */
export interface MatchResult {
  matched: boolean;
  counts: MonitorVulnCounts;
  /** The findings this scan found that the last one didn't: what the rules see (§4.11). */
  added: FoundVuln[];
  fixedFindings: number;
}

/** The matching step's outcome on a scan (WP 16.10's record). */
export interface ScanMatch {
  counts: MonitorVulnCounts;
  newFindings: number;
  fixedFindings: number;
}

export interface VulnsService {
  /** The matching step of a scan: the inventory it just wrote, with the target's facts; its checks marked. */
  matchInventory(target: VulnTarget, items: readonly InventoryRow[], signal: AbortSignal): Promise<ScanMatch>;
  /** Open findings by package and place (`placeKey`), for the inventory's counts. */
  findingsByPackage(target: VulnTarget): Promise<Map<string, number>>;
  match(
    target: VulnTarget,
    packages: readonly ScannedPackage[],
    facts: FixFacts,
    signal: AbortSignal,
  ): Promise<MatchResult>;
  status(): MonitorFeedsStatus;
  refresh(feed: MonitorFeed, signal: AbortSignal): Promise<void>;
  list(params: Params<'monitor.vulns.list'>): Promise<Result<'monitor.vulns.list'>>;
  get(findingId: string): Promise<MonitorVulnDetail>;
  ignore(params: Params<'monitor.vulns.ignore'>): Promise<void>;
  unignore(findingId: string): Promise<void>;
  close(): void;
}

const OSV_STATE = 'osv';
const iso = (at: number | null): string | null => (at === null ? null : new Date(at).toISOString());
const rankOf = (severity: MonitorVulnFinding['severity']): number =>
  MONITOR_VULN_SEVERITIES.indexOf(severity);
const emptyCounts = (): MonitorVulnCounts => ({ critical: 0, high: 0, medium: 0, low: 0, unknown: 0 });

/** Open findings by severity: ignored and fixed ones left out. */
function countsOf(findings: readonly MonitorVulnFinding[]): MonitorVulnCounts {
  const counts = emptyCounts();
  for (const finding of findings) if (finding.status === 'open') counts[finding.severity] += 1;
  return counts;
}

const refuse = (reason: 'invalidRange' | 'noProject', message: string): never => {
  throw suiteError('INVALID_INPUT', message, { data: { reason } });
};

/** The ignore in force for a finding: the team's first, then this computer's; an ended one is none. */
function ignoreOf(
  stored: StoredFinding,
  local: readonly LocalIgnore[],
  team: readonly MonitorProjectIgnore[],
  now: number,
): MonitorIgnore | null {
  const { primaryId, aliases, package: pkg } = stored.found;
  const live = (until: string | null | undefined) =>
    until === null || until === undefined || Date.parse(until) > now;
  const shared = team.find(
    (entry) =>
      (entry.id === primaryId || aliases.includes(entry.id)) &&
      (entry.package === undefined || entry.package === pkg.name) &&
      live(entry.until),
  );
  // The project file doesn't say when; this computer's first sighting stands in.
  if (shared)
    return { reason: shared.reason, until: shared.until ?? null, team: true, at: iso(stored.firstSeenAt)! };
  const own = local.find(
    (entry) => entry.primaryId === primaryId && entry.package === pkg.name && live(entry.until),
  );
  return own ? { reason: own.reason, until: own.until, team: false, at: own.at } : null;
}

/** A stored finding as the contract has it, its OSV text aside. */
function viewOf(stored: StoredFinding, ignore: MonitorIgnore | null): MonitorVulnFinding {
  const { details, publishedAt, modifiedAt, ...found } = stored.found;
  void details;
  void publishedAt;
  void modifiedAt;
  return {
    ...found,
    status: stored.status === 'fixed' ? 'fixed' : ignore ? 'ignored' : 'open',
    ignore: stored.status === 'fixed' ? null : ignore,
    firstSeenAt: iso(stored.firstSeenAt)!,
    fixedAt: iso(stored.fixedAt),
  };
}

/** Most severe first, then the higher score, then by id: a stable order for pages. */
const bySeverity = (a: MonitorVulnFinding, b: MonitorVulnFinding): number =>
  rankOf(a.severity) - rankOf(b.severity) ||
  (b.score ?? -1) - (a.score ?? -1) ||
  (a.findingId < b.findingId ? -1 : a.findingId > b.findingId ? 1 : 0);

const isOffset = (value: unknown): value is { o: number } =>
  isRecord(value) && typeof value['o'] === 'number' && Number.isInteger(value['o']) && value['o'] >= 0;

export function createVulnsService(deps: VulnsDeps): VulnsService {
  const { cache, targets } = deps;

  const storeOf = (target: VulnTarget): TargetStore => {
    if ('serverId' in target) return targets.server(target.serverId);
    const store = targets.project(target.projectId);
    if (!store) throw suiteError('NOT_FOUND', `Project ${target.projectId} has no scan yet`);
    return store;
  };
  const projectOf = (target: VulnTarget): string | null =>
    'serverId' in target ? targets.linkedProject(target.serverId) : target.projectId;

  /** The records OSV's API holds for each key: cached hits and records first, the rest asked for. */
  async function fromApi(
    packages: readonly MonitorPackage[],
    signal: AbortSignal,
  ): Promise<Map<string, OsvRecord[]>> {
    const now = deps.now();
    const keys = packages.map(packageKey);
    const hits = cache.hits(keys, now);
    const missing = packages.filter((pkg) => !hits.has(packageKey(pkg)));
    if (missing.length > 0) {
      // With every key known here, sorted: a request never tells which packages one server or Project holds (§4.6
      // step 3, §4.15).
      const known = cache.knownKeys(now).flatMap((key) => packageFromKey(key) ?? []);
      const ask = [...new Map([...missing, ...known].map((pkg) => [packageKey(pkg), pkg])).entries()]
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([, pkg]) => pkg);
      const asked = await deps.client.query(ask, signal);
      const needed = new Set(missing.map(packageKey));
      cache.putHits(
        [...asked].filter(([key]) => needed.has(key)),
        now,
      );
      cache.putHits(
        [...asked].filter(([key]) => !needed.has(key)),
        now,
        false,
      );
      for (const [key, found] of asked) hits.set(key, found);
      cache.setFeedState(OSV_STATE, { refreshedAt: now, error: null });
    }
    return recordsFor(hits, signal);
  }

  /** The records behind `hits`, fetched where the cache has none or an older one. */
  async function recordsFor(
    hits: ReadonlyMap<string, { id: string; modified: string }[]>,
    signal: AbortSignal,
  ) {
    const wanted = new Map<string, string>();
    for (const list of hits.values()) for (const hit of list) wanted.set(hit.id, hit.modified);
    const cached = cache.records([...wanted.keys()]);
    const stale = [...wanted].filter(([id, modified]) => {
      const record = cached.get(id);
      return record === undefined || Date.parse(record.modified) < Date.parse(modified);
    });
    const fetched = await fetchRecords(
      deps.client,
      stale.map(([id]) => id),
      signal,
    );
    cache.putRecords(fetched, deps.now());
    for (const record of fetched) cached.set(record.id, record);
    const byKey = new Map<string, OsvRecord[]>();
    for (const [key, list] of hits)
      byKey.set(
        key,
        list.flatMap((hit) => (cached.has(hit.id) ? [cached.get(hit.id)!] : [])),
      );
    return byKey;
  }

  /** The records offline mode's index names for each key, read from the dumps. */
  async function fromDumps(
    packages: readonly MonitorPackage[],
    signal: AbortSignal,
  ): Promise<Map<string, OsvRecord[]>> {
    const byDump = new Map<string, MonitorPackage[]>();
    for (const pkg of packages) {
      const dump = dumpOf(pkg.ecosystem);
      if (dump !== null) byDump.set(dump, [...(byDump.get(dump) ?? []), pkg]);
    }
    await deps.dumps.ensure([...byDump.keys()], signal);
    cache.setFeedState(OSV_STATE, { refreshedAt: deps.now(), error: null });
    const byKey = new Map<string, OsvRecord[]>();
    for (const [dump, list] of byDump) {
      const idsOf = new Map(list.map((pkg) => [packageKey(pkg), cache.offlineIds(pkg.ecosystem, pkg.name)]));
      const records = new Map(
        (await deps.dumps.records(dump, new Set([...idsOf.values()].flat()), signal)).map((r) => [r.id, r]),
      );
      for (const [key, ids] of idsOf)
        byKey.set(
          key,
          ids.flatMap((id) => (records.has(id) ? [records.get(id)!] : [])),
        );
    }
    return byKey;
  }

  /**
   * Each package's records, under its own key: a RHEL package's from each of its product's streams (streams.ts),
   * every other's as it is asked.
   */
  async function inStreams(
    packages: readonly MonitorPackage[],
    fetch: (each: MonitorPackage[]) => Promise<Map<string, OsvRecord[]>>,
  ): Promise<Map<string, OsvRecord[]>> {
    const byKey = new Map(packages.map((pkg) => [packageKey(pkg), streamsOf(pkg)]));
    const each = [...new Map([...byKey.values()].flat().map((pkg) => [packageKey(pkg), pkg])).values()];
    const found = await fetch(each);
    return new Map(
      [...byKey].map(([key, variants]) => {
        const records = variants.flatMap((variant) => found.get(packageKey(variant)) ?? []);
        return [key, [...new Map(records.map((record) => [record.id, record])).values()]];
      }),
    );
  }

  /** Runs `fetch` under the feed's rule, noting its failure's code as the feed's last error; the last data stays. */
  async function noting<T>(feed: OsvFeed, fetch: () => Promise<T>): Promise<T> {
    try {
      return await deps.feeds.run(feed, fetch);
    } catch (error) {
      const previous = cache.feedState(OSV_STATE);
      cache.setFeedState(OSV_STATE, { ...previous, error: isSuiteError(error) ? error.code : 'INTERNAL' });
      throw error;
    }
  }

  /** Every target's findings as the contract has them. */
  async function viewsOf(store: VulnsStore, projectId: string | null): Promise<MonitorVulnFinding[]> {
    const now = deps.now();
    const team = projectId === null ? [] : await targets.teamIgnores(projectId);
    const local = store.vulnIgnores();
    return store.vulnFindings().map((stored) => viewOf(stored, ignoreOf(stored, local, team, now)));
  }

  /** The finding with `findingId`, wherever it is. */
  function locate(findingId: string): { target: VulnTarget; store: VulnsStore; stored: StoredFinding } {
    const all: { target: VulnTarget; store: VulnsStore }[] = [
      ...targets.servers().map(({ serverId, store }) => ({ target: { serverId }, store })),
      ...targets.projects().map(({ projectId, store }) => ({ target: { projectId }, store })),
    ];
    for (const { target, store } of all) {
      const stored = store.vulnFindings().find((finding) => finding.found.findingId === findingId);
      if (stored) return { target, store, stored };
    }
    throw suiteError('NOT_FOUND', `No finding ${findingId}`);
  }

  const service: VulnsService = {
    async matchInventory(target, items, signal) {
      const packages = items.map((item) => ({
        package: { ecosystem: item.ecosystem, name: item.name, version: item.version },
        scope: item.scope,
        location: item.location,
        private: item.private,
      }));
      const result = await service.match(target, packages, targets.fixFacts(target), signal);
      if (result.matched) storeOf(target).markChecked(deps.now());
      return { counts: result.counts, newFindings: result.added.length, fixedFindings: result.fixedFindings };
    },

    async findingsByPackage(target) {
      const store =
        'serverId' in target ? targets.server(target.serverId) : targets.project(target.projectId);
      const counts = new Map<string, number>();
      if (!store) return counts;
      for (const finding of await viewsOf(store, projectOf(target)))
        if (finding.status === 'open') {
          const key = placeKey(finding.package, finding.location);
          counts.set(key, (counts.get(key) ?? 0) + 1);
        }
      return counts;
    },

    close: () => cache.close(),

    async match(target, packages, facts, signal) {
      const store = storeOf(target);
      const feed = osvFeedOn(deps.settings());
      // Each scan keeps the dumps to what offline matching still needs (security review of #834: retention).
      await deps.dumps.prune(feed === 'osvDumps');
      if (feed === null)
        return {
          matched: false,
          counts: countsOf(await viewsOf(store, projectOf(target))),
          added: [],
          fixedFindings: 0,
        };
      // Only public packages, each a valid key, ever go further (§4.6 step 2); one private now is forgotten, so no
      // later request covers it either.
      cache.forget(packages.filter((p) => p.private).flatMap((p) => streamsOf(p.package)));
      const sent = packages.filter((p) => !p.private && MonitorPackageSchema.safeParse(p.package).success);
      const unique = [...new Map(sent.map((p) => [packageKey(p.package), p.package])).values()];
      const byKey = await noting(feed, () =>
        inStreams(unique, (each) => (feed === 'osv' ? fromApi(each, signal) : fromDumps(each, signal))),
      );
      const found: FoundVuln[] = [];
      for (const scanned of sent) {
        const matches = (byKey.get(packageKey(scanned.package)) ?? []).flatMap((record) => {
          const match = matchRecord(record, scanned.package, feed === 'osvDumps');
          return match === null ? [] : [match];
        });
        for (const vulnerability of groupMatches(matches)) {
          const own = new Set(vulnerability.matches.map((match) => match.record.id));
          const aliases = [...cache.records(vulnerability.aliases).values()].filter(
            (record) => !own.has(record.id),
          );
          found.push(
            buildFinding(scanned, vulnerability, rate(scanned.scope, vulnerability.matches, aliases), facts),
          );
        }
      }
      const diff = diffFindings(store.vulnFindings(), found, deps.now());
      store.replaceVulnFindings(diff.findings);
      return {
        matched: true,
        counts: countsOf(await viewsOf(store, projectOf(target))),
        added: diff.added,
        fixedFindings: diff.fixedFindings,
      };
    },

    status() {
      const settings = deps.settings();
      const state = cache.feedState(OSV_STATE);
      const error = SuiteErrorCodeSchema.safeParse(state.error);
      return {
        osv: {
          enabled: settings['monitor.vulnerabilityData'],
          lastRefreshAt: iso(state.refreshedAt),
          error: error.success ? error.data : null,
          source: settings['monitor.vulns.source'],
        },
        endOfLife: deps.endOfLife.status(),
      };
    },

    async refresh(feed, signal) {
      const settings = deps.settings();
      if (feed === 'endOfLife') {
        await deps.endOfLife.refresh(signal);
        return;
      }
      const on = osvFeedOn(settings);
      if (on === null) feedOff(settings['monitor.vulns.source'] === 'offline' ? 'osvDumps' : 'osv');
      const packages = cache.knownKeys(deps.now()).flatMap((key) => packageFromKey(key) ?? []);
      await noting(on, async () => {
        if (on === 'osvDumps') {
          const dumps = [...new Set(packages.flatMap((pkg) => dumpOf(pkg.ecosystem) ?? []))];
          await deps.dumps.ensure(dumps, signal, true);
        } else {
          const asked = await deps.client.query(packages, signal);
          // A refresh asks only keys already known: their stamps stay, so they still age out.
          cache.putHits([...asked], deps.now(), false);
          await recordsFor(asked, signal);
        }
        cache.setFeedState(OSV_STATE, { refreshedAt: deps.now(), error: null });
      });
    },

    async list({ serverId, projectId, scope, minSeverity, status, cursor }) {
      const scoped: { store: VulnsStore; projectId: string | null }[] =
        serverId !== undefined
          ? [{ store: targets.server(serverId), projectId: targets.linkedProject(serverId) }]
          : projectId !== undefined
            ? (() => {
                const store = targets.project(projectId);
                return store ? [{ store, projectId }] : [];
              })()
            : [
                ...targets
                  .servers()
                  .map((s) => ({ store: s.store, projectId: targets.linkedProject(s.serverId) })),
                ...targets.projects().map((p) => ({ store: p.store, projectId: p.projectId })),
              ];
      const all = (await Promise.all(scoped.map((t) => viewsOf(t.store, t.projectId))))
        .flat()
        .sort(bySeverity);
      const floor = minSeverity === undefined ? MONITOR_VULN_SEVERITIES.length : rankOf(minSeverity);
      const listed = all.filter(
        (finding) =>
          (scope === undefined || finding.scope === scope) &&
          rankOf(finding.severity) <= floor &&
          (status === undefined || finding.status === status),
      );
      const offset = decodeCursor(cursor, isOffset)?.o ?? 0;
      if (offset > listed.length) refuse('invalidRange', 'Not a cursor from this list');
      const end = offset + MONITOR_VULNS_PAGE_MAX;
      return {
        findings: listed.slice(offset, end),
        counts: countsOf(all),
        nextCursor: end < listed.length ? encodeCursor({ o: end }) : null,
      };
    },

    async get(findingId) {
      const { target, store, stored } = locate(findingId);
      const view = (await viewsOf(store, projectOf(target))).find(
        (finding) => finding.findingId === findingId,
      )!;
      const { details, publishedAt, modifiedAt } = stored.found;
      return { ...view, details, publishedAt, modifiedAt };
    },

    async ignore({ findingId, reason, until, team }) {
      const { target, store, stored } = locate(findingId);
      const now = deps.now();
      if (until !== undefined && !(Date.parse(until) > now))
        refuse('invalidRange', 'An ignore ends in the future');
      const { primaryId, package: pkg } = stored.found;
      if (!team) {
        store.setVulnIgnore({
          primaryId,
          package: pkg.name,
          reason,
          until: until ?? null,
          at: new Date(now).toISOString(),
        });
        return;
      }
      const projectId = projectOf(target);
      if (projectId === null)
        refuse(
          'noProject',
          'This server isn’t linked to a Project: its findings can be ignored on this computer only',
        );
      await targets.writeTeamIgnores(projectId!, (ignores) => [
        ...ignores.filter((entry) => !(entry.id === primaryId && entry.package === pkg.name)),
        { id: primaryId, package: pkg.name, reason, ...(until === undefined ? {} : { until }) },
      ]);
    },

    async unignore(findingId) {
      const { target, store, stored } = locate(findingId);
      const { primaryId, aliases, package: pkg } = stored.found;
      store.removeVulnIgnore(primaryId, pkg.name);
      const projectId = projectOf(target);
      if (projectId === null) return;
      const ids = new Set([primaryId, ...aliases]);
      const matches = (entry: MonitorProjectIgnore) =>
        ids.has(entry.id) && (entry.package === undefined || entry.package === pkg.name);
      if ((await targets.teamIgnores(projectId)).some(matches))
        await targets.writeTeamIgnores(projectId, (ignores) => ignores.filter((entry) => !matches(entry)));
    },
  };
  return service;
}
