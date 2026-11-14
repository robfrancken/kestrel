import { z } from 'zod';

// Local sites Phase 3 plan §3.4 (WP 13.18, 2.32.0): sharing one running site on the LAN or through a tunnel. Never by
// default, never resumed after a restart, always with an expiry from SHARE_MINUTES, and a share key on by default.
// Tunnel tokens are write-only: sites.shares.setToken takes one, and no result ever carries it back. The share key
// never rides in a site's URL: only sites.shares.start and sites.shares.link return it, as `shareSecret`, a name the
// log redactor scrubs, and the Share dialog appends it for Copy and the QR code.

export const SHARE_KINDS = ['lan', 'cloudflare', 'ngrok', 'expose'] as const;
export type ShareKind = (typeof SHARE_KINDS)[number];

/** The tools a tunnel runs: cloudflared (managed, or the user's own), and the user's own ngrok or Expose. */
export const TUNNEL_KINDS = ['cloudflare', 'ngrok', 'expose'] as const;
/** The tunnels that take the user's token. */
export const TUNNEL_TOKEN_KINDS = ['ngrok', 'expose'] as const;

export const SHARE_MINUTES = [15, 60, 240, 480] as const;
// ended: the share stopped by itself, and lingers with its reason (ENDED_SHARE_PROBLEMS) until the next one starts.
export const SHARE_STATES = ['starting', 'on', 'failed', 'ended'] as const;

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

/** Why an ended share ended. */
export const ENDED_SHARE_PROBLEMS = [
  'expired',
  'siteStopped',
  'addressGone',
] as const satisfies readonly ShareProblem[];

/** The query parameter the share listener reads the key from; the URL a site carries never has it. */
export const SHARE_KEY_PARAMETER = 'share-key';

/** A private IPv4 address a LAN share may listen on: 10/8, 172.16/12 or 192.168/16. */
export function isPrivateIpv4(address: string): boolean {
  const [a, b] = address.split('.').map(Number);
  return a === 10 || (a === 172 && b !== undefined && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

export interface SiteShare {
  kind: ShareKind;
  state: (typeof SHARE_STATES)[number];
  url: string | null; // the public or LAN URL, never with the share key; null until known and once ended
  address: string | null; // the LAN address it listens on
  startedAt: string;
  expiresAt: string;
  requireKey: boolean;
  problem: ShareProblem | null;
  // Capture and snapshot design §5.4 (2.34.0): the tester ticked Record visitors for this share; off by default.
  recordingVisitors: boolean;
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
export const PrivateIpv4Schema = z
  .ipv4()
  .refine(isPrivateIpv4, 'A private address: 10/8, 172.16/12 or 192.168/16');
/** The share key: 16 random bytes in hex. */
export const ShareSecretSchema = z.string().regex(/^[0-9a-f]{32}$/);
/** A share's URL: http or https, with no query or fragment, so it can never carry the key. */
export const ShareUrlSchema = z
  .url({ protocol: /^https?$/ })
  .max(2048)
  .refine((url) => {
    const parsed = new URL(url);
    return parsed.search === '' && parsed.hash === '' && !url.includes('?') && !url.includes('#');
  }, 'A share URL has no query or fragment');
export const TunnelTokenKindSchema = z.enum(TUNNEL_TOKEN_KINDS);
/** A token as the provider issues it: printable ASCII, no spaces. */
export const TunnelTokenSchema = z
  .string()
  .min(1)
  .max(512)
  .regex(/^[\x21-\x7e]+$/);

const iso = z.string().min(1).max(64);

export const SiteShareSchema = z
  .object({
    kind: ShareKindSchema,
    state: z.enum(SHARE_STATES),
    url: ShareUrlSchema.nullable(),
    address: PrivateIpv4Schema.nullable(),
    startedAt: iso,
    expiresAt: iso,
    requireKey: z.boolean(),
    problem: z.enum(SHARE_PROBLEMS).nullable(),
    recordingVisitors: z.boolean().default(false),
  })
  .superRefine((share, ctx) => {
    if (share.state === 'ended' && !(ENDED_SHARE_PROBLEMS as readonly string[]).includes(share.problem ?? ''))
      ctx.addIssue({ code: 'custom', path: ['problem'], message: 'An ended share names why it ended' });
  });

const siteId = z.string().min(1).max(64);
// Capture and snapshot design §5.4 (2.34.0): `recordVisitors` turns the share's capture on, unchecked at every new share.
const startCommon = {
  siteId,
  minutes: ShareMinutesSchema,
  requireKey: z.boolean().default(true),
  recordVisitors: z.boolean().default(false),
};
const tunnelStart = <K extends (typeof TUNNEL_KINDS)[number]>(kind: K) =>
  z.object({ ...startCommon, kind: z.literal(kind) });

/** sites.shares.start: a LAN share names the private address it listens on; a tunnel needs none. */
export const ShareStartParamsSchema = z.discriminatedUnion('kind', [
  z.object({ ...startCommon, kind: z.literal('lan'), address: PrivateIpv4Schema }),
  tunnelStart('cloudflare'),
  tunnelStart('ngrok'),
  tunnelStart('expose'),
]);

/** What start answers: the share, and its key (null when off, or when the share failed before it began). */
export const ShareStartResultSchema = z.object({
  share: SiteShareSchema,
  shareSecret: ShareSecretSchema.nullable(),
});

/** sites.shares.link: the live share's URL and key, for Copy and the QR code; both null when nothing is shared. */
export const ShareLinkSchema = z.object({
  url: ShareUrlSchema.nullable(),
  shareSecret: ShareSecretSchema.nullable(),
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
  addresses: z.array(z.object({ name: z.string().min(1).max(64), address: PrivateIpv4Schema })).max(32),
});
