import type http from 'node:http';

import type { LoopbackListener } from '../loopback';
import type { ShareRoute } from '../router/client';
import {
  listenProxy,
  malformed,
  type CaptureSink,
  type Decision,
  type Forward,
  type RouterPages,
} from '../router/proxy.ts';
import { isPrivateAddress } from './address.ts';
import { checkKey, keyCookie, keyCookieName, withoutKeyCookies } from './key.ts';

// A share's listener (sites Phase 3 plan §3.4): one running site's port, exposed on 127.0.0.1 for a tunnel's end or on
// the private address a LAN share picked, and nowhere else. It is the router's proxy core (limits, header filter,
// upgrade relay, pages) with one upstream, 127.0.0.1:<site port>, behind the share key. Host is forwarded as received,
// and the client's forwarding headers are replaced. It closes at the share's expiry by the wall clock, so a laptop
// that slept past it serves nothing more. The router's worker runs this file: Node built-ins and local `.ts` files
// only. It logs nothing.
//
// Capture (capture and snapshot design §5.4): a share records nothing unless it was started with Record visitors
// (`route.capture`). It tells the site's app which it is with `X-Suite-Via` (`share`, or `share-recorded`), replacing
// any value a visitor sent, so the app's recorder skips an unrecorded share's requests. The key never reaches a
// record: a request with it in the URL is redirected, and the key cookie is gone before the headers are recorded.

/** How often the wall clock is checked against the expiry: timers stop while the computer sleeps, the clock doesn't. */
const EXPIRY_CHECK_MS = 10_000;
const KEY_PATTERN = /^[0-9a-f]{32}$/;
/** The longest share (480 minutes), plus a minute for the clocks of the core and this thread. */
const MAX_SHARE_MS = (8 * 60 + 1) * 60_000;

/** Why a route can't be listened for, as the error's `code`, or null. */
function routeProblem(route: ShareRoute): 'notPrivate' | 'invalid' | 'expired' | null {
  if (route.bind !== '127.0.0.1' && !isPrivateAddress(route.bind)) return 'notPrivate';
  const portOk = Number.isInteger(route.target) && route.target >= 1 && route.target <= 65_535;
  const keyOk = route.shareSecret === null || KEY_PATTERN.test(route.shareSecret);
  if (!portOk || !keyOk || (route.proto !== 'http' && route.proto !== 'https')) return 'invalid';
  if (!Number.isFinite(route.expiresAt) || route.expiresAt <= Date.now()) return 'expired';
  return route.expiresAt > Date.now() + MAX_SHARE_MS ? 'invalid' : null;
}

/**
 * Whether a WebSocket handshake comes from the share's own pages: no Origin, or `<proto>://<Host>`. SameSite=Lax doesn't
 * cover it: LAN shares on one address are same-site with each other, as are tunnels under a domain the public suffix
 * list doesn't name.
 */
function sameOrigin(req: http.IncomingMessage, proto: ShareRoute['proto']): boolean {
  const { origin } = req.headers;
  return (
    origin === undefined || origin.toLowerCase() === `${proto}://${(req.headers.host ?? '').toLowerCase()}`
  );
}

function decideShare(
  req: http.IncomingMessage,
  route: ShareRoute,
  port: number,
  upgrade: boolean,
  pages: RouterPages,
): Decision {
  const status = malformed(req);
  if (status !== null) return { kind: 'refuse', status };
  const forward: Forward = {
    kind: 'forward',
    port: route.target,
    // The site's deep link opens {brand}: never offered to a share's visitor.
    link: null,
    proto: route.proto,
    // The visitor's port is Host's own (LAN) or the scheme's default (a tunnel).
    forwardedPort: null,
    // Every share's key cookie, this one's or another's, never reaches a site, the key off or on.
    rewrite: withoutKeyCookies,
    own: [['X-Suite-Via', route.capture ? 'share-recorded' : 'share']],
    ...(route.capture
      ? {
          capture: {
            siteId: route.capture.siteId,
            via: 'share' as const,
            visitor: route.bind === '127.0.0.1' ? 'tunnel' : (req.socket.remoteAddress ?? null),
          },
        }
      : {}),
  };
  if (route.shareSecret === null) return forward;
  const name = keyCookieName(port);
  const key = checkKey(req.url ?? '', req.headersDistinct.cookie ?? [], route.shareSecret, name);
  // A WebSocket can't follow a redirect: it needs the cookie.
  if (key.kind === 'url' && !upgrade) {
    const cookie = keyCookie(name, route.shareSecret, route.expiresAt, route.proto === 'https');
    return { kind: 'redirect', location: key.location, cookie };
  }
  if (key.kind !== 'cookie' || (upgrade && !sameOrigin(req, route.proto)))
    return pages.denied
      ? { kind: 'page', status: 403, page: pages.denied, link: null }
      : { kind: 'refuse', status: 403 };
  return forward;
}

/**
 * Listens for one share at an OS-assigned port. Rejects with an error whose `code` is `notPrivate` (a bind address
 * other than 127.0.0.1 or a private IPv4 one), `invalid`, `expired`, or Node's (EADDRNOTAVAIL: the address is gone).
 * `onExpired` is called once if the expiry closes it; `close()` ends every open connection. `capture` records its
 * visitors when the route says so.
 */
export async function listenShare(
  route: ShareRoute,
  pages: RouterPages,
  onExpired: () => void,
  capture: CaptureSink | null = null,
): Promise<LoopbackListener> {
  const problem = routeProblem(route);
  if (problem !== null)
    throw Object.assign(new Error(`The share can't listen (${problem})`), { code: problem });

  let ended = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expire = () => {
    if (ended) return;
    ended = true;
    clearTimeout(timer);
    // After the refusal in hand is written.
    setImmediate(() => void listener.close());
    onExpired();
  };

  const listener = await listenProxy({
    addresses: [route.bind],
    port: 0,
    secure: null,
    unreachable: pages.unreachable,
    capture: route.capture ? capture : null,
    decide(req, port, upgrade) {
      if (Date.now() < route.expiresAt) return decideShare(req, route, port, upgrade, pages);
      expire();
      return { kind: 'refuse', status: 403 };
    },
  });
  const check = () => {
    const left = route.expiresAt - Date.now();
    if (left <= 0) return expire();
    timer = setTimeout(check, Math.min(left, EXPIRY_CHECK_MS));
  };
  check();
  const close = (): Promise<void> => {
    ended = true;
    clearTimeout(timer);
    return listener.close();
  };
  return { port: listener.port, address: () => listener.address(), close };
}
