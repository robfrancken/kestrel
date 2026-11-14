import { z } from 'zod';

import { AppletIdSchema } from './applets';

// Suite principles and shell design §3: every outbound connection passes the egress gate (`@suite/egress`, F2,
// WP 11.2) with a purpose, and appears in the Network ledger. Loopback is always allowed and never listed.

export const EGRESS_PROTOCOLS = ['tcp', 'tls', 'https', 'ssh'] as const;
export type EgressProtocol = (typeof EGRESS_PROTOCOLS)[number];

/**
 * Monitor applet design §4.15 (2.59.0): the public data feeds {applet.monitor} fetches, each only while its setting is
 * on. `osv` is api.osv.dev, `osvDumps` OSV's dumps for offline matching, `endOfLife` endoflife.date.
 */
export const EGRESS_FEED_IDS = ['osv', 'osvDumps', 'endOfLife'] as const;
export type EgressFeedId = (typeof EGRESS_FEED_IDS)[number];

/** What configured the connection; removing it revokes its allow rule (§3.2). */
export type EgressSource =
  | { kind: 'connection'; id: string }
  | { kind: 'server'; id: string }
  | { kind: 'account'; id: string }
  | { kind: 'provider'; id: string }
  | { kind: 'download'; jobId: string }
  | { kind: 'update' }
  | { kind: 'tunnel'; id: string }
  // Local sites design §4.8 (WP 13.6): a site's run branch, whose `git fetch` reaches the remote's host.
  | { kind: 'site'; id: string }
  // Review Phase 3 plan §3.1.4 (WP 14.15): a review window's hosts, while it is open.
  | { kind: 'reviewWindow'; id: string }
  // WP 5.20: a git sync target's remote, by host. Git opens its own sockets, so the ledger notes it and can't block it.
  | { kind: 'sync'; id: string }
  // WP 5.2 (2.48.0): the plugin registry's signed list, by host.
  | { kind: 'registry'; id: string }
  // Monitor applet design §4.15 (2.59.0): a public data feed, while its setting is on; turning it off revokes the rule.
  | { kind: 'feed'; id: EgressFeedId };

/** Why a connection is made (§3.2). `applet` is an applet id, 'shell' or 'core'. */
export interface EgressPurpose {
  applet: string;
  reason: string;
  source: EgressSource;
}

/** One Network ledger row (§3.4). Never a URL, path, query string or credential: host and port only. */
export interface LedgerEntry {
  host: string;
  port: number;
  protocol: EgressProtocol;
  applet: string;
  reason: string;
  source: EgressSource;
  sourceName: string | null; // the configuration's own name (a connection's, a Server's); the UI words it per kind
  firstSeen: string;
  lastUsed: string;
  count: number; // connections made
  blocked: number; // attempts refused with EGRESS_DENIED
  allowed: boolean; // allowed now: its configuration still exists or a live rule covers it
}

/** `data` of EGRESS_DENIED (§3.2). */
export interface EgressDeniedData {
  host: string;
  port: number;
  applet: string;
  reason: string;
}

const port = z.number().int().min(1).max(65_535);
const count = z.number().int().nonnegative();

export const EgressProtocolSchema = z.enum(EGRESS_PROTOCOLS);

export const EgressSourceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('connection'), id: z.string() }),
  z.object({ kind: z.literal('server'), id: z.string() }),
  z.object({ kind: z.literal('account'), id: z.string() }),
  z.object({ kind: z.literal('provider'), id: z.string() }),
  z.object({ kind: z.literal('download'), jobId: z.string() }),
  z.object({ kind: z.literal('update') }),
  z.object({ kind: z.literal('tunnel'), id: z.string() }),
  z.object({ kind: z.literal('site'), id: z.string() }),
  z.object({ kind: z.literal('reviewWindow'), id: z.string() }),
  z.object({ kind: z.literal('sync'), id: z.string() }),
  z.object({ kind: z.literal('registry'), id: z.string() }),
  z.object({ kind: z.literal('feed'), id: z.enum(EGRESS_FEED_IDS) }),
]);

const reason = z.string().min(1).max(200);

export const EgressPurposeSchema = z.object({
  applet: AppletIdSchema,
  reason,
  source: EgressSourceSchema,
});

export const LedgerEntrySchema = z.object({
  host: z.string().min(1),
  port,
  protocol: EgressProtocolSchema,
  applet: AppletIdSchema,
  reason,
  source: EgressSourceSchema,
  sourceName: z.string().nullable(),
  firstSeen: z.string(),
  lastUsed: z.string(),
  count,
  blocked: count,
  allowed: z.boolean(),
});

export const EgressDeniedDataSchema = z.object({
  host: z.string().min(1),
  port,
  applet: AppletIdSchema,
  reason: z.string(),
});
