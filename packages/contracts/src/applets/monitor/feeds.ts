import { z } from 'zod';

import type { EgressFeedId } from '#contracts/egress';
import { SuiteErrorCodeSchema, type SuiteErrorCode } from '#contracts/errors';
import { MonitorTimeSchema } from './servers';

// Monitor applet design §4.15 and MON-20 (WP 16.9, Phase 2): the two public data feeds, each opt-in by its own
// setting (`monitor.vulnerabilityData`, `monitor.endOfLifeData`), off by default. While one is on, its hosts are
// allowed (egress source kind `feed`) and listed in the ledger under `monitor`; off, nothing is requested. Only a
// public package's ecosystem, name and version are ever sent, merged across every server and Project.

export const MONITOR_FEEDS = ['osv', 'endOfLife'] as const;
export type MonitorFeed = (typeof MONITOR_FEEDS)[number];
export const MonitorFeedSchema = z.enum(MONITOR_FEEDS);

/** Each feed's host, by its egress source id: what the opt-in card names before the switch turns on. */
export const MONITOR_FEED_HOSTS: Readonly<Record<EgressFeedId, string>> = {
  osv: 'api.osv.dev',
  osvDumps: 'osv-vulnerabilities.storage.googleapis.com',
  endOfLife: 'endoflife.date',
};

/** How OSV's data is matched (setting `monitor.vulns.source`): its API, or its dumps downloaded and matched here. */
export const MONITOR_VULN_SOURCES = ['api', 'offline'] as const;
export type MonitorVulnSource = (typeof MONITOR_VULN_SOURCES)[number];

/** `error`: the last refresh's failure (EGRESS_DENIED, RATE_LIMITED, TIMEOUT…), a code only; the last data stays. */
export interface MonitorFeedStatus {
  enabled: boolean;
  lastRefreshAt: string | null;
  error: SuiteErrorCode | null;
}

export interface MonitorFeedsStatus {
  osv: MonitorFeedStatus & { source: MonitorVulnSource };
  endOfLife: MonitorFeedStatus;
}

const status = z.object({
  enabled: z.boolean(),
  lastRefreshAt: MonitorTimeSchema.nullable(),
  error: SuiteErrorCodeSchema.nullable(),
});

export const MonitorFeedsStatusSchema = z.object({
  osv: status.extend({ source: z.enum(MONITOR_VULN_SOURCES) }),
  endOfLife: status,
});
