import { BrowserUrlSchema, CAPTURE_LIMITS, type BrowserHost } from '@suite/contracts';
import { isLoopbackHost, originKey, originKeys } from '@suite/egress';

// Where a review window's site may go (review Phase 3 plan §3.1.3–§3.1.5), as main's filter and navigation handlers
// judge it: loopback only at the window's own origins, any other host only over https and only when the window's
// lists name it, never the dev server's origin (by any loopback name), never `file:`, `chrome:` or `devtools:`. The
// core's proxy judges the same way and is what enforces; this is the quick path that says what was refused. Pure.

/** The window's lists, as keys (`originKey`) a URL's host and port are looked up by. */
export interface SiteLists {
  loopback: Set<string>;
  hosts: Set<string>;
}

export type SiteVerdict = { allowed: true } | { allowed: false; host?: string; port?: number };

const REFUSED: SiteVerdict = { allowed: false };
/** What a subframe may show besides a covered URL: its own blank or inline document, or inline data. */
const FRAME_LOCAL = /^(?:about:(?:blank|srcdoc)|data:|blob:)/i;

export function siteLists(lists: { loopback: readonly string[]; hosts: readonly BrowserHost[] }): SiteLists {
  return {
    loopback: originKeys(lists.loopback),
    hosts: new Set(lists.hosts.map(({ host, port }) => originKey(host, port))),
  };
}

/** Whether a request to `url` may go ahead; `refuses` names the dev server's origin (egress's `originRefuser`). */
export function judgeRequest(
  url: string,
  lists: SiteLists,
  refuses: (host: string, port: number) => boolean,
): SiteVerdict {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return REFUSED;
  }
  if (parsed.protocol === 'data:' || parsed.protocol === 'blob:') return { allowed: true };
  const secure = parsed.protocol === 'https:' || parsed.protocol === 'wss:';
  if (!secure && parsed.protocol !== 'http:' && parsed.protocol !== 'ws:') return REFUSED;
  const host = parsed.hostname;
  const port = parsed.port === '' ? (secure ? 443 : 80) : Number(parsed.port);
  const key = originKey(host, port);
  const covered = isLoopbackHost(host) ? lists.loopback.has(key) : secure && lists.hosts.has(key);
  return covered && !refuses(host, port) ? { allowed: true } : { allowed: false, host, port };
}

/** Whether a frame may navigate to `url`: a covered http(s) URL, or in a subframe its own blank or inline document. */
export function judgeNavigation(
  url: string,
  isMainFrame: boolean,
  lists: SiteLists,
  refuses: (host: string, port: number) => boolean,
): SiteVerdict {
  if (FRAME_LOCAL.test(url)) return isMainFrame ? REFUSED : { allowed: true };
  if (!/^https?:/i.test(url)) return REFUSED;
  return judgeRequest(url, lists, refuses);
}

/**
 * A URL as main reports it to the core (security review of #365, notes for PR 7): http(s) only, without its user
 * name, password or fragment, cut to CAPTURE_LIMITS.url; undefined for anything else (`about:blank`, `data:`), so the
 * event never fails the contract.
 */
export function reportedUrl(url: string): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined;
  parsed.username = '';
  parsed.password = '';
  parsed.hash = '';
  const checked = BrowserUrlSchema.safeParse(parsed.toString().slice(0, CAPTURE_LIMITS.url));
  return checked.success ? checked.data : undefined;
}
