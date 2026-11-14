import {
  MONITOR_WATCHER_SITES_MAX,
  type MonitorRules,
  type MonitorSite,
  type MonitorSiteState,
} from '@suite/contracts';

import type { ProjectSiteCheck } from './projects';
import type { DiscoveredSite } from './remote/types';
import type { SiteAnswer, SiteCheck } from './seams';
import type { SamplesStore } from './store/samples';

// Server observability (WP 16.22): site checks from the server. Discovery lists the sites nginx serves; each gets the
// paths its linked Projects' project files set (`monitor.checks`), else `/`. Each cycle asks them on the Server and
// records the status and the time as `site.status` and `site.ms`, the site's name and path as the series. A check is
// down when it isn't answered as expected (its status, else any 2xx or 3xx) in 2 checks in a row, and slow when its
// p95 over the slow rule's window is over its threshold.

/** A check's series and its alerts' subject: the site's name and the path, `shop.example.com/health`. */
export const siteKey = (check: { name: string; path: string }): string => `${check.name}${check.path}`;

/** The longest key a check may have: its alert's title holds it whole. */
const KEY_MAX = 200;

/** Checks in a row not answered as expected that make a site down. */
export const SITE_DOWN_CHECKS = 2;

/** The checks for a server's sites: each Project's paths on a site nginx serves, else `/`; each key once. */
export function siteTargets(
  sites: readonly DiscoveredSite[],
  checks: readonly ProjectSiteCheck[],
): SiteCheck[] {
  const targets = new Map<string, SiteCheck>();
  for (const site of sites) {
    const own = checks.filter((check) => check.site === site.name);
    const paths = own.length > 0 ? own : [{ projectId: null, path: '/', expect: null }];
    for (const { projectId, path, expect } of paths) {
      const key = siteKey({ name: site.name, path });
      if (targets.has(key) || key.length > KEY_MAX || targets.size >= MONITOR_WATCHER_SITES_MAX) continue;
      targets.set(key, { name: site.name, path, tls: site.tls, port: site.port, expect, projectId });
    }
  }
  return [...targets.values()];
}

/** Whether a status is what its check expects: that status, else any 2xx or 3xx. */
export const answered = (status: number, expect: number | null): boolean =>
  expect !== null ? status === expect : status >= 200 && status < 400;

/** A check between cycles: its last answer and when (epoch ms), and how many checks in a row it wasn't as expected. */
export interface SiteState {
  status: number;
  ms: number;
  at: number;
  bad: number;
}

const isState = (value: unknown): value is SiteState =>
  typeof value === 'object' &&
  value !== null &&
  ['status', 'ms', 'at', 'bad'].every((field) =>
    Number.isSafeInteger((value as Record<string, unknown>)[field]),
  );

/** The states a fact holds, by key; an entry that doesn't fit is left out. */
export function parseSiteStates(value: unknown): Map<string, SiteState> {
  const states = new Map<string, SiteState>();
  if (typeof value !== 'object' || value === null) return states;
  for (const [key, state] of Object.entries(value)) if (isState(state)) states.set(key, state);
  return states;
}

/** The checks a fact holds; one that doesn't fit is left out. */
export function parseSiteTargets(value: unknown): SiteCheck[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (target): target is SiteCheck =>
      typeof target === 'object' &&
      target !== null &&
      typeof (target as SiteCheck).name === 'string' &&
      typeof (target as SiteCheck).path === 'string' &&
      typeof (target as SiteCheck).tls === 'boolean' &&
      Number.isInteger((target as SiteCheck).port) &&
      ((target as SiteCheck).expect === null || Number.isInteger((target as SiteCheck).expect)) &&
      ((target as SiteCheck).projectId === null || typeof (target as SiteCheck).projectId === 'string'),
  );
}

/** Each target's state after this cycle's answers: one without an answer keeps its last. */
export function nextSiteStates(
  targets: readonly SiteCheck[],
  previous: ReadonlyMap<string, SiteState>,
  answers: readonly SiteAnswer[],
  now: number,
): Map<string, SiteState> {
  const next = new Map<string, SiteState>();
  for (const target of targets) {
    const key = siteKey(target);
    const answer = answers.find((one) => one.name === target.name && one.path === target.path);
    const before = previous.get(key);
    if (answer)
      next.set(key, {
        status: answer.status,
        ms: answer.ms,
        at: now,
        bad: answered(answer.status, target.expect) ? 0 : (before?.bad ?? 0) + 1,
      });
    else if (before) next.set(key, before);
  }
  return next;
}

/** A check's state as the Health tab shows it. */
export function siteStateOf(
  state: SiteState | undefined,
  p95Ms: number | null,
  rules: Pick<MonitorRules, 'siteSlow'>,
): MonitorSiteState {
  if (!state) return 'unchecked';
  if (state.bad >= SITE_DOWN_CHECKS) return 'down';
  return p95Ms !== null && p95Ms > rules.siteSlow.p95Ms ? 'slow' : 'up';
}

/** The nearest-rank percentile `p` (0–1) of `values`, or null with none. */
export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))] ?? null;
}

/** A check's p95 response time over the last `minutes` before `now` (epoch ms), from its stored times; null with none. */
export function siteP95(
  store: Pick<SamplesStore, 'values'>,
  key: string,
  now: number,
  minutes: number,
): number | null {
  const to = Math.floor(now / 1000) + 1;
  return percentile(store.values('site.ms', key, to - 1 - minutes * 60, to), 0.95);
}

/** The checks as monitor.sites.list answers them. */
export function siteViews(
  targets: readonly SiteCheck[],
  states: ReadonlyMap<string, SiteState>,
  p95: (key: string) => number | null,
  rules: Pick<MonitorRules, 'siteSlow'>,
): MonitorSite[] {
  return targets.map((target) => {
    const key = siteKey(target);
    const state = states.get(key);
    const p95Ms = p95(key);
    return {
      name: target.name,
      path: target.path,
      tls: target.tls,
      port: target.port,
      expect: target.expect,
      status: state?.status ?? null,
      ms: state?.ms ?? null,
      p95Ms: p95Ms === null ? null : Math.round(p95Ms),
      state: siteStateOf(state, p95Ms, rules),
      checkedAt: state ? new Date(state.at).toISOString() : null,
      projectId: target.projectId,
    };
  });
}
