import type { NativeServiceState, ShareProblem, SiteShare, SystemChangeKind } from '@suite/contracts';

import type { MockState } from '#mock-core/runtime/state';
import { SITE_IDS } from './fixtures';

// The mock's Phase 3 state (local sites Phase 3 plan §3): what is installed and installing, which system changes are
// on, the native services' states, each site's share, and which tunnel tokens exist (only that one exists: the mock
// keeps no token). The `sites` scenario installs PHP 8.4, an older Node 22, Postgres and cloudflared, and runs
// Postgres; `sites-shared` also turns .test and HTTPS on and shares shop through a Cloudflare quick tunnel.

export interface InstalledRuntime {
  kind: string;
  version: string;
  line: string;
  size: number;
  host: string;
  licence: string;
}

export interface NativeRecord {
  state: NativeServiceState;
  port: number | null;
  uiPort: number | null;
}

export interface Phase3Store {
  /** By `<kind>@<version>`. */
  readonly installed: Map<string, InstalledRuntime>;
  /** Installs in flight, by install id. */
  readonly installs: Map<
    string,
    { kind: string; version: string; timers: Set<ReturnType<typeof setTimeout>> }
  >;
  readonly system: Map<SystemChangeKind, { appliedAt: string }>;
  /** Native services that were started at least once, by id. */
  readonly native: Map<string, NativeRecord>;
  /** Each site's share: live, failed, or ended with its reason until the next one starts. */
  readonly shares: Map<string, SiteShare>;
  /** The live shares' keys, by site. They never ride in a site's URL. */
  readonly shareSecrets: Map<string, string>;
  readonly shareTimers: Map<string, ReturnType<typeof setTimeout>>;
  readonly tokens: Set<'ngrok' | 'expose'>;
  /** Adopted worktrees' paths, mapped to their site ids. */
  readonly adopted: Map<string, string>;
  /** The other timers: share starts and native services' states. */
  readonly timers: Set<ReturnType<typeof setTimeout>>;
  seq: number;
}

export const runtimeKey = (kind: string, version: string): string => `${kind}@${version}`;

const SEEDED: readonly InstalledRuntime[] = [
  {
    kind: 'php',
    version: '8.4.23',
    line: '8.4',
    size: 21_400_000,
    host: 'dl.static-php.dev',
    licence: 'PHP-3.01',
  },
  { kind: 'node', version: '22.21.1', line: '22', size: 48_100_000, host: 'nodejs.org', licence: 'MIT' },
  {
    kind: 'postgres',
    version: '18.6.1',
    line: '18',
    size: 31_000_000,
    host: 'github.com',
    licence: 'PostgreSQL',
  },
  {
    kind: 'cloudflared',
    version: '2026.10.3',
    line: '2026',
    size: 39_500_000,
    host: 'github.com',
    licence: 'Apache-2.0',
  },
];

const stores = new WeakMap<MockState, Phase3Store>();

/** The mock's Phase 3 store; the first use seeds the scenario and registers its clean-up. */
export function phase3Of(mock: MockState): Phase3Store {
  const existing = stores.get(mock);
  if (existing) return existing;
  const created: Phase3Store = {
    installed: new Map(),
    installs: new Map(),
    system: new Map(),
    native: new Map(),
    shares: new Map(),
    shareSecrets: new Map(),
    shareTimers: new Map(),
    tokens: new Set(),
    adopted: new Map(),
    timers: new Set(),
    seq: 0,
  };
  stores.set(mock, created);
  mock.lifecycle.closed.push(() => {
    for (const install of created.installs.values()) for (const timer of install.timers) clearTimeout(timer);
    for (const timer of created.shareTimers.values()) clearTimeout(timer);
    for (const timer of created.timers) clearTimeout(timer);
    created.installs.clear();
    created.shareTimers.clear();
  });
  if (mock.scenario.sites) {
    for (const runtime of SEEDED)
      if (runtime.kind !== 'php' || mock.scenario.sitesPhp !== 'none')
        created.installed.set(runtimeKey(runtime.kind, runtime.version), runtime);
    created.native.set('postgres-18', { state: 'running', port: 5432, uiPort: null });
  }
  if (mock.scenario.sitesShared) {
    const now = mock.now().getTime();
    const at = new Date(now - 8 * 60_000).toISOString();
    created.system.set('testNames', { appliedAt: at });
    created.system.set('caTrust', { appliedAt: at });
    created.shares.set(SITE_IDS.shop, {
      kind: 'cloudflare',
      state: 'on',
      url: 'https://quiet-river-4821.trycloudflare.com/',
      address: null,
      startedAt: at,
      expiresAt: new Date(now + 52 * 60_000).toISOString(),
      requireKey: true,
      problem: null,
      recordingVisitors: false,
    });
    created.shareSecrets.set(SITE_IDS.shop, '5f0c2a9d41e7b3c86a1d9e2f4b7c0a35');
    created.shareTimers.set(
      SITE_IDS.shop,
      setTimeout(() => endShare(mock, SITE_IDS.shop, 'expired'), 52 * 60_000),
    );
  }
  return created;
}

/**
 * Ends a site's share. Stop (no reason) forgets it; expiry, the site stopping or the LAN address going leave it
 * `ended` with that reason until the next share starts. Either way the key is gone and every window hears of it.
 */
export function endShare(mock: MockState, siteId: string, reason?: ShareProblem): void {
  const store = phase3Of(mock);
  clearTimeout(store.shareTimers.get(siteId));
  store.shareTimers.delete(siteId);
  store.shareSecrets.delete(siteId);
  const share = store.shares.get(siteId);
  if (!share) return;
  if (reason === undefined) store.shares.delete(siteId);
  else if (share.state === 'starting' || share.state === 'on')
    store.shares.set(siteId, { ...share, state: 'ended', url: null, problem: reason });
  else return;
  mock.events.broadcast('sites.changed', { siteId, reason: 'updated' });
}

/** Runs `run` after `ms`, unless the mock closes first. */
export function later(timers: Set<ReturnType<typeof setTimeout>>, ms: number, run: () => void): void {
  const timer = setTimeout(() => {
    timers.delete(timer);
    run();
  }, ms);
  timers.add(timer);
}
