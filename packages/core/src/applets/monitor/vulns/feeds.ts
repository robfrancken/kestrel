import { MONITOR_FEED_HOSTS, suiteError, type EgressPurpose, type Settings } from '@suite/contracts';
import type { EgressGate } from '@suite/egress';

import { feedResponse, feedText, withFeedRule } from '#core/egress/feed';

// Monitor applet design §4.15, MON-20: vulnerability data reaches OSV only while `monitor.vulnerabilityData` is on.
// Through the API (`monitor.vulns.source` 'api') that is api.osv.dev; offline, OSV's dumps on
// osv-vulnerabilities.storage.googleapis.com, and nothing about the inventory leaves the computer. As end-of-life
// data's (WP 16.12), each run of requests is admitted by a one-off rule for its host alone under the `feed` owner,
// ending with the run, and the setting is checked again before every request: off, a request is refused EGRESS_DENIED
// before the gate is asked, so nothing connects (egress/feed.ts holds the shared part).

export type OsvFeed = 'osv' | 'osvDumps';

const PORT = 443;
/** A scan's queries and records, or a refresh; the rule ends with them in any case. */
const API_RULE_MS = 30 * 60_000;
/** Downloading and indexing a dump of hundreds of MB. */
const DUMPS_RULE_MS = 3 * 60 * 60_000;
const API_TIMEOUT_MS = 60_000;
const DUMP_TIMEOUT_MS = 60 * 60_000;

/** The ledger's purpose for vulnerability data, under each host's own `feed` owner. */
export const vulnsPurpose = (id: OsvFeed): EgressPurpose => ({
  applet: 'monitor',
  reason: 'vulnerability data',
  source: { kind: 'feed', id },
});

/** The OSV feed the settings turn on, if any. */
export function osvFeedOn(
  settings: Pick<Settings, 'monitor.vulnerabilityData' | 'monitor.vulns.source'>,
): OsvFeed | null {
  if (!settings['monitor.vulnerabilityData']) return null;
  return settings['monitor.vulns.source'] === 'offline' ? 'osvDumps' : 'osv';
}

/** EGRESS_DENIED for a feed whose setting is off: nothing is asked of the gate. */
export function feedOff(id: OsvFeed): never {
  throw suiteError('EGRESS_DENIED', `${MONITOR_FEED_HOSTS[id]} isn't reached while its data is turned off`, {
    data: { host: MONITOR_FEED_HOSTS[id], port: PORT, applet: 'monitor', reason: 'feed' },
  });
}

/** A request to api.osv.dev: the answer's text up to `maxBytes`, or null for a 404. */
export type FeedText = (
  url: string,
  init: Omit<RequestInit, 'signal' | 'redirect'>,
  maxBytes: number,
  signal: AbortSignal,
) => Promise<string | null>;

/** A request to OSV's dumps: the 200 answer, its body unread, or null for a 404. */
export type FeedDownload = (url: string, signal: AbortSignal) => Promise<Response | null>;

export interface OsvFeeds {
  /** Runs `run` under the feed's own rule; EGRESS_DENIED, with no rule made, unless the settings turn it on. */
  run<T>(id: OsvFeed, run: () => Promise<T>): Promise<T>;
  text: FeedText;
  download: FeedDownload;
}

export function createOsvFeeds(gate: EgressGate, settings: () => Settings): OsvFeeds {
  const check = (id: OsvFeed): void => {
    if (osvFeedOn(settings()) !== id) feedOff(id);
  };
  const call = (id: OsvFeed, timeoutMs: number) => ({
    host: MONITOR_FEED_HOSTS[id],
    purpose: vulnsPurpose(id),
    timeoutMs,
  });
  return {
    async run(id, run) {
      check(id);
      return withFeedRule(gate, call(id, 0), id === 'osv' ? API_RULE_MS : DUMPS_RULE_MS, run);
    },
    async text(url, init, maxBytes, signal) {
      check('osv');
      return feedText(gate, url, init, { ...call('osv', API_TIMEOUT_MS), maxBytes }, signal);
    },
    async download(url, signal) {
      check('osvDumps');
      return feedResponse(gate, url, { method: 'GET' }, call('osvDumps', DUMP_TIMEOUT_MS), signal);
    },
  };
}
