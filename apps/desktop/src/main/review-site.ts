import type { Certificate, Session, WebContents } from 'electron';

import { BrowserUrlSchema, CAPTURE_LIMITS, type BrowserHost, type MainMethods } from '@suite/contracts';
import { isLoopbackHost, originKey, originKeys } from '@suite/egress';

// A review window's site view (review Phase 3 plan §3.1.3–§3.1.5): where it may go, and the handlers that hold it to
// that. Main's filter and navigation handlers judge a URL the same way the core's proxy does, which is what enforces:
// loopback only at the window's own origins, any other host only over https and only when the window's lists name it,
// never the dev server's origin (by any loopback name), never `file:`, `chrome:` or `devtools:`. Every permission,
// device, download and client certificate is refused, and the only password answered is the proxy's.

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

type ProxyCredentials = MainMethods['main.reviewWindow.open']['params']['proxy'];

/** What a site view's guards tell its review window. */
export interface SiteHooks {
  lists: () => SiteLists;
  refuses: (host: string, port: number) => boolean;
  /** A refused request or navigation (the window reports each host and port at most once a second). */
  blocked: (verdict: SiteVerdict, url?: string) => void;
  navigated: (url: string) => void;
  report: (reason: 'crashed' | 'captureRequested') => void;
}

/** Chromium asks again when the proxy refuses the credentials: past this, the window stops answering. */
const PROXY_ANSWERS_MAX = 10;

/**
 * The partition's own rules: every permission, device, screen share and download refused, no spell checker, the
 * request filter, and every connection through the proxy. `siteId` is the site view's webContents id.
 */
export async function guardSession(
  session: Session,
  siteId: number,
  proxy: Pick<ProxyCredentials, 'port'>,
  hooks: SiteHooks,
): Promise<void> {
  session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  session.setPermissionCheckHandler(() => false);
  session.setDevicePermissionHandler(() => false);
  session.setDisplayMediaRequestHandler((_request, callback) => callback({}));
  session.on('select-hid-device', (event, _details, callback) => {
    event.preventDefault();
    callback();
  });
  session.on('select-usb-device', (event, _details, callback) => {
    event.preventDefault();
    callback();
  });
  session.on('select-serial-port', (event, _ports, _contents, callback) => {
    event.preventDefault();
    callback('');
  });
  session.on('will-download', (event, item) => {
    event.preventDefault();
    hooks.blocked(judgeRequest(item.getURL(), { loopback: new Set(), hosts: new Set() }, hooks.refuses));
  });
  session.setSpellCheckerEnabled(false);
  session.webRequest.onBeforeRequest((details, callback) => {
    // The site's DevTools front end, its own webContents, loads its own pages; nothing else passes here.
    const frontEnd = details.webContentsId !== undefined && details.webContentsId !== siteId;
    if (frontEnd && details.url.startsWith('devtools://')) return callback({});
    const verdict = judgeRequest(details.url, hooks.lists(), hooks.refuses);
    if (!verdict.allowed) hooks.blocked(verdict);
    callback(verdict.allowed ? {} : { cancel: true });
  });
  const rules = `127.0.0.1:${proxy.port}`;
  // `<-loopback>` takes Chromium's own loopback bypass off, so the site's loopback requests reach the proxy too.
  await session.setProxy({
    mode: 'fixed_servers',
    proxyRules: `http=${rules};https=${rules}`,
    proxyBypassRules: '<-loopback>',
  });
}

/** The site view's own handlers: navigation, popups, webviews, the proxy's challenge, crashes and the tester's keys. */
export function guardContents(
  contents: WebContents,
  proxy: ProxyCredentials,
  platform: NodeJS.Platform,
  hooks: SiteHooks,
): void {
  const judged = (event: { url: string; isMainFrame: boolean; preventDefault(): void }): void => {
    const verdict = judgeNavigation(event.url, event.isMainFrame, hooks.lists(), hooks.refuses);
    if (verdict.allowed) return;
    event.preventDefault();
    hooks.blocked(verdict);
  };
  contents.on('will-frame-navigate', judged);
  contents.on('will-redirect', judged);
  contents.on('will-attach-webview', (event) => event.preventDefault());
  contents.setWindowOpenHandler(({ url }) => {
    const verdict = judgeNavigation(url, true, hooks.lists(), hooks.refuses);
    if (verdict.allowed) void contents.loadURL(url).catch(() => undefined);
    else hooks.blocked(verdict, url);
    return { action: 'deny' };
  });
  let proxyAnswers = 0;
  contents.on('login', (event, _details, authInfo, callback) => {
    event.preventDefault();
    const ours = authInfo.isProxy && authInfo.host === '127.0.0.1' && authInfo.port === proxy.port;
    if (ours && proxyAnswers < PROXY_ANSWERS_MAX) {
      proxyAnswers++;
      return callback(proxy.username, proxy.password);
    }
    callback();
    // A site's own password prompt: the strip says to open it in the browser.
    if (!authInfo.isProxy) hooks.blocked({ allowed: false, host: authInfo.host, port: authInfo.port });
  });
  contents.on('select-bluetooth-device', (event, _devices, callback) => {
    event.preventDefault();
    callback('');
  });
  // Electron would otherwise offer the first certificate in the user's store.
  contents.on('select-client-certificate', (event, _url, _certificates, callback) => {
    event.preventDefault();
    (callback as (certificate?: Certificate) => void)();
  });
  // A page's `beforeunload` never keeps the window on it.
  contents.on('will-prevent-unload', (event) => event.preventDefault());
  // Only certificates the system trusts (a `.test` site's when the user trusted sites' CA): said explicitly.
  contents.on('certificate-error', (event, _url, _error, _certificate, callback) => {
    event.preventDefault();
    callback(false);
  });
  contents.on('did-navigate', (_event, url) => hooks.navigated(url));
  contents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
    if (isMainFrame) hooks.navigated(url);
  });
  contents.on('render-process-gone', () => hooks.report('crashed'));
  contents.on('unresponsive', () => hooks.report('crashed'));
  contents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || input.isAutoRepeat) return;
    const command = platform === 'darwin' ? input.meta && !input.control : input.control && !input.meta;
    const key = input.key.toLowerCase();
    if (command && input.shift && !input.alt && key === 's') {
      event.preventDefault();
      hooks.report('captureRequested');
    } else if (
      input.key === 'F12' ||
      (command && key === 'i' && (platform === 'darwin' ? input.alt : input.shift))
    ) {
      // Only the tester's keys open the site's DevTools: the page can't press them.
      event.preventDefault();
      if (contents.isDevToolsOpened()) contents.closeDevTools();
      else contents.openDevTools({ mode: 'detach' });
    }
  });
  contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
}
