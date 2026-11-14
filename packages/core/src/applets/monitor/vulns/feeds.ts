import {
  MONITOR_FEED_HOSTS,
  suiteError,
  type EgressPurpose,
  type EgressSource,
  type Settings,
} from '@suite/contracts';
import type { EgressGate } from '@suite/egress';

import type { FeedFetch } from './osv/client';

// Monitor applet design §4.15, MON-20: vulnerability data reaches OSV only while `monitor.vulnerabilityData` is on.
// Through the API (`monitor.vulns.source` 'api') that is api.osv.dev; offline, it is OSV's dumps on
// osv-vulnerabilities.storage.googleapis.com, and nothing about the inventory leaves the computer. Each host has a
// standing rule under its own `feed` owner while its mode is on, and none otherwise; every request is admitted by that
// rule alone and follows no redirect, as the plugin registry's fetch does. With the setting off, a request is refused
// EGRESS_DENIED before the gate is asked, so nothing connects. The setting guard revokes a rule the moment its feed
// turns off. End-of-life data (endoflife.date) is WP 16.12's.

export type OsvFeed = 'osv' | 'osvDumps';

const PORT = 443;

/** The ledger's purpose for vulnerability data. */
export const VULNS_PURPOSE = { applet: 'monitor', reason: 'vulnerability data' } as const;

export const feedOwner = (id: OsvFeed): EgressSource => ({ kind: 'feed', id });

const purposeOf = (id: OsvFeed): EgressPurpose => ({ ...VULNS_PURPOSE, source: feedOwner(id) });

/** The OSV feed the settings turn on, if any. */
export function osvFeedOn(
  settings: Pick<Settings, 'monitor.vulnerabilityData' | 'monitor.vulns.source'>,
): OsvFeed | null {
  if (!settings['monitor.vulnerabilityData']) return null;
  return settings['monitor.vulns.source'] === 'offline' ? 'osvDumps' : 'osv';
}

/** EGRESS_DENIED for a feed whose setting is off: nothing is asked of the gate. */
export function feedOff(id: OsvFeed | 'endOfLife'): never {
  throw suiteError('EGRESS_DENIED', `${MONITOR_FEED_HOSTS[id]} isn't reached while its data is turned off`, {
    data: { host: MONITOR_FEED_HOSTS[id], port: PORT, applet: VULNS_PURPOSE.applet, reason: 'feed' },
  });
}

export interface OsvFeeds {
  /** Registers the rule of the feed `settings` turn on and revokes the other's. */
  sync(settings: Settings): void;
  /** The gate's fetch for `id`; EGRESS_DENIED unless the settings turn that feed on now. */
  fetchFor(id: OsvFeed): FeedFetch;
}

export function createOsvFeeds(gate: EgressGate, settings: () => Settings): OsvFeeds {
  const sync = (current: Settings): void => {
    const on = osvFeedOn(current);
    for (const id of ['osv', 'osvDumps'] as const) {
      if (id === on)
        gate.allowFor(
          feedOwner(id),
          [{ host: MONITOR_FEED_HOSTS[id], port: PORT, protocol: 'https' }],
          VULNS_PURPOSE,
        );
      else gate.revokeOwner(feedOwner(id));
    }
  };
  return {
    sync,
    fetchFor: (id) => (url, init) => {
      const current = settings();
      sync(current);
      if (osvFeedOn(current) !== id) feedOff(id);
      return gate.fetch(url, init, purposeOf(id), { redirect: 'error', ownRulesOnly: true });
    },
  };
}

// ── The setting guard's hook: a feed turned off loses its rule at once ──────────────────────────────────────────────

const synced = new WeakMap<object, OsvFeeds['sync']>();

/** Registers `feeds` for the store its settings live in. */
export function registerOsvFeeds(store: object, feeds: OsvFeeds): void {
  synced.set(store, feeds.sync);
}

/** Called by the monitor applet's setting guard with the settings a change gives. */
export function settingsChanging(store: object, next: Settings): void {
  synced.get(store)?.(next);
}
