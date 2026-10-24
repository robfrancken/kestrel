import { z } from 'zod';

// Local sites Phase 3 plan §3.4 (WP 13.18, 2.32.0): sharing one running site on the LAN or through a tunnel. Never by
// default, never resumed after a restart, always with an expiry from SHARE_MINUTES, and a share key on by default.
// Tunnel tokens are write-only: sites.shares.setToken takes one, and no result ever carries it back.

export const SHARE_KINDS = ['lan', 'cloudflare', 'ngrok', 'expose'] as const;
export type ShareKind = (typeof SHARE_KINDS)[number];

/** The tools a tunnel runs: cloudflared (managed, or the user's own), and the user's own ngrok or Expose. */
export const TUNNEL_KINDS = ['cloudflare', 'ngrok', 'expose'] as const;
/** The tunnels that take the user's token. */
export const TUNNEL_TOKEN_KINDS = ['ngrok', 'expose'] as const;

export const SHARE_MINUTES = [15, 60, 240, 480] as const;
export const SHARE_STATES = ['starting', 'on', 'failed'] as const;

export const SHARE_PROBLEMS = [
  'toolNotFound',
  'tokenMissing',
  'toolFailed',
  'urlNotFound', // the tool printed no public URL in time
  'expired',
  'siteStopped',
  'addressGone', // the LAN address disappeared (another network)
  'viteNotShared', // the page loads assets from Vite's dev server, which other devices can't reach
] as const;
export type ShareProblem = (typeof SHARE_PROBLEMS)[number];

export interface SiteShare {
  kind: ShareKind;
  state: (typeof SHARE_STATES)[number];
  url: string | null; // the public or LAN URL, with the share key when one is required
  address: string | null; // the LAN address it listens on
  startedAt: string;
  expiresAt: string;
  requireKey: boolean;
  problem: ShareProblem | null;
}

export interface ShareTool {
  kind: (typeof TUNNEL_KINDS)[number];
  binary: string | null; // null: not found
  version: string | null;
  managed: boolean; // {brand}'s pinned cloudflared
  hasToken: boolean;
  tokenNeeded: boolean;
}

export const ShareKindSchema = z.enum(SHARE_KINDS);
export const ShareMinutesSchema = z.literal(SHARE_MINUTES);
export const TunnelTokenKindSchema = z.enum(TUNNEL_TOKEN_KINDS);
/** A token as the provider issues it: printable ASCII, no spaces. */
export const TunnelTokenSchema = z
  .string()
  .min(1)
  .max(512)
  .regex(/^[\x21-\x7e]+$/);

const iso = z.string().min(1).max(64);

export const SiteShareSchema = z.object({
  kind: ShareKindSchema,
  state: z.enum(SHARE_STATES),
  url: z.string().max(2048).nullable(),
  address: z.string().max(64).nullable(),
  startedAt: iso,
  expiresAt: iso,
  requireKey: z.boolean(),
  problem: z.enum(SHARE_PROBLEMS).nullable(),
});

export const ShareToolSchema = z.object({
  kind: z.enum(TUNNEL_KINDS),
  binary: z.string().min(1).max(4096).nullable(),
  version: z.string().max(64).nullable(),
  managed: z.boolean(),
  hasToken: z.boolean(),
  tokenNeeded: z.boolean(),
});

export const ShareToolsSchema = z.object({
  tools: z.array(ShareToolSchema).max(TUNNEL_KINDS.length),
  addresses: z.array(z.object({ name: z.string().min(1).max(64), address: z.ipv4() })).max(32),
});
