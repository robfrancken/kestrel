import { z } from 'zod';

import { PersonaIdSchema, PersonaSchema } from '#contracts/personas';
import { CompareSideSchema } from './captures';
import { EvidenceDataSchema } from './evidence';
import { HOST_PATTERN_SOURCE, TargetUrlSchema } from './sessions';

// Review Phase 3 plan §3.1 (WP 14.15, RV9): the review window. Main shows the site under test in a sandboxed view
// with its own in-memory session and no preload; every connection it makes goes through a loopback proxy in the core
// that asks the egress gate. Nothing beyond the target's own origin is reached until the tester allows it, for the
// window or for the repository. The app window that opened it drives it; main reports what happens in it.

/** At most this many review windows are open, the hosts one may reach, and the blocked hosts it lists. */
export const BROWSERS_MAX = 20;
export const BROWSER_HOSTS_MAX = 100;
export const BROWSER_BLOCKED_MAX = 50;
export const BROWSER_LOOPBACK_MAX = 50;

/** Why main or the core tells the opening window about a review window. */
export const BROWSER_CHANGE_REASONS = [
  'navigated',
  'blocked',
  'captureRequested',
  'closed',
  'crashed',
] as const;
export type BrowserChangeReason = (typeof BROWSER_CHANGE_REASONS)[number];

/**
 * `data.reason` of INVALID_INPUT from review.browser.*: a URL the window may not reach (`data.host`) until the tester
 * allows it, plain `http:` off this machine included; a session with nowhere to test; past BROWSERS_MAX windows or
 * BROWSER_HOSTS_MAX hosts. 2.65.0: a persona the target's site doesn't list, or a target that isn't a site
 * (`noPersona`); a base site that isn't the session's pull request's base run, or doesn't serve (`noBase`).
 */
export const BROWSER_REFUSALS = ['notCovered', 'noTarget', 'tooMany', 'noPersona', 'noBase'] as const;

/** A host and a port the window may reach beyond its target: a lowercase DNS name or an IP literal. */
export interface BrowserHost {
  host: string;
  port: number;
}

export interface ReviewBrowser {
  id: string;
  sessionId: string;
  url: string; // where it is now, query values elided
  loopback: string[]; // `host:port` loopback origins it may reach: the target's, and those the tester added
  hosts: BrowserHost[]; // other hosts allowed for it, or remembered for the repository
  blocked: (BrowserHost & { count: number })[]; // what the page tried to reach and was refused, most recent first
  overlay: boolean; // a design mock-up is shown over it
  persona?: { id: string; label: string }; // 2.65.0: signed in as this persona, in its own partition
  base?: { siteId: string; url: string }; // 2.65.0: side by side, the base site's view and where it is now
}

/** A DNS name, a dotted-quad IPv4 address, or a bracketed IPv6 one (HOST_PATTERN_SOURCE): never a URL or a path. */
export const BROWSER_HOST_PATTERN = new RegExp(`^${HOST_PATTERN_SOURCE}$`);

const port = z.number().int().min(1).max(65_535);
const browserId = z.string().min(1).max(256);
export const BrowserHostSchema = z.object({
  host: z.string().min(1).max(253).regex(BROWSER_HOST_PATTERN),
  port,
});
/** A loopback origin as `host:port`. */
export const LoopbackOriginSchema = z
  .string()
  .max(260)
  .refine((origin) => {
    const at = origin.lastIndexOf(':');
    return (
      at > 0 &&
      BROWSER_HOST_PATTERN.test(origin.slice(0, at)) &&
      port.safeParse(Number(origin.slice(at + 1))).success
    );
  }, 'Expected host:port');

/** An http(s) URL with no user name or password: the address the tester types, or where main says a window is. */
export const BrowserUrlSchema = TargetUrlSchema;

export const ReviewBrowserSchema = z.object({
  id: browserId,
  sessionId: z.string().min(1).max(256),
  url: BrowserUrlSchema,
  loopback: z.array(LoopbackOriginSchema).max(BROWSER_LOOPBACK_MAX),
  hosts: z.array(BrowserHostSchema).max(BROWSER_HOSTS_MAX),
  blocked: z.array(BrowserHostSchema.extend({ count: z.number().int().min(1) })).max(BROWSER_BLOCKED_MAX),
  overlay: z.boolean(),
  persona: PersonaSchema.pick({ id: true, label: true }).optional(),
  base: z.object({ siteId: z.string().min(1).max(256), url: BrowserUrlSchema }).optional(),
});

/**
 * review.browser.open's params (2.65.0): `persona` signs the window in as that persona of the target's site;
 * `baseSiteId` opens it side by side with the base site. One window per session, persona and layout: opening it again
 * answers the one that is open.
 */
export const BrowserOpenParamsSchema = z.strictObject({
  sessionId: z.string().min(1).max(256),
  persona: PersonaIdSchema.optional(),
  baseSiteId: z.string().min(1).max(256).optional(),
});

/** Where to go: a URL, or a step through the window's history. */
export const BrowserNavigationSchema = z.union([
  z.strictObject({ url: BrowserUrlSchema }),
  z.enum(['back', 'forward', 'reload']),
]);

/** How a mock-up is drawn over the site: as it is, or as its difference from the page (2.57.0). */
export const OVERLAY_BLENDS = ['normal', 'difference'] as const;
export type OverlayBlend = (typeof OVERLAY_BLENDS)[number];

/**
 * A mock-up over the site (plan §3.2.2): the image as base64, which the core sniffs and walks, and how to show it.
 * `blend` and `visible` (2.57.0) default to drawn as it is and shown; hidden, the mock-up keeps its place.
 */
export const OverlayFields = {
  image: EvidenceDataSchema,
  opacity: z.number().min(0.1).max(0.9),
  offset: z.strictObject({
    x: z.number().int().min(-4_096).max(4_096),
    y: z.number().int().min(-4_096).max(4_096),
  }),
  follow: z.boolean(),
  blend: z.enum(OVERLAY_BLENDS).default('normal'),
  visible: z.boolean().default(true),
};

/** review.browser.overlay's params: a mock-up over the window's site, or the overlay off. */
export const BrowserOverlayParamsSchema = z.union([
  z.strictObject({ browserId, ...OverlayFields }),
  z.strictObject({ browserId, off: z.literal(true) }),
]);

export const BrowserChangeSchema = z.object({
  browserId,
  reason: z.enum(BROWSER_CHANGE_REASONS),
  url: BrowserUrlSchema.optional(),
  host: BrowserHostSchema.shape.host.optional(),
  port: port.optional(),
  side: CompareSideSchema.optional(), // 2.65.0: which view, on a side-by-side window
});
