import type http from 'node:http';

import type { LoopbackListener } from '../loopback';
import type { LocalUiRoute } from './client';
import { listenProxy, malformed, type Decision, type RouterPages } from './proxy.ts';

// A local web UI behind the router (#886's follow-up): Mailpit's, or RustFS's console. Neither has a sign-in or checks
// Host, so a page that rebinds its DNS to 127.0.0.1 could read what it holds and delete it. The UI listens on a
// loopback port only the core knows (`target`); this listener serves its advertised port on 127.0.0.1 and forwards
// there, but only for a Host of 127.0.0.1:<port> or localhost:<port>: a rebound name gets 421 Misdirected Request. A
// request another site's page sends straight to 127.0.0.1 (a WebSocket, a form's POST) names that page in Origin, and
// gets 403. It is the router's proxy core, as a share's listener is, so the same limits, header filter and upgrade
// relay apply. The router's worker runs this file: Node built-ins and local `.ts` files only. It logs nothing.

const isPort = (port: number): boolean => Number.isInteger(port) && port >= 1 && port <= 65_535;

/** The Hosts the UI answers, as a browser sends them for its own address: its port on 127.0.0.1 and on localhost. */
const ownHosts = (port: number): string[] => [`127.0.0.1:${port}`, `localhost:${port}`];

/** Forwards a request to the UI only when it names the UI's own address, and comes from no other site's page. */
export function decideLocalUi(req: http.IncomingMessage, route: LocalUiRoute): Decision {
  const status = malformed(req);
  if (status !== null) return { kind: 'refuse', status };
  const hosts = ownHosts(route.port);
  if (!hosts.includes((req.headers.host ?? '').toLowerCase())) return { kind: 'refuse', status: 421 };
  const { origin } = req.headers;
  if (origin !== undefined && !hosts.some((host) => origin.toLowerCase() === `http://${host}`))
    return { kind: 'refuse', status: 403 };
  return { kind: 'forward', port: route.target, link: null, proto: 'http', forwardedPort: null };
}

/**
 * Listens for one local UI on 127.0.0.1 at its advertised port. Rejects with an error whose `code` is `invalid` (a port
 * out of range, or the UI's own) or Node's (EADDRINUSE: something else holds the port). `close()` ends every open
 * connection.
 */
export async function listenLocalUi(route: LocalUiRoute, pages: RouterPages): Promise<LoopbackListener> {
  if (!isPort(route.port) || !isPort(route.target) || route.port === route.target)
    throw Object.assign(new Error('The local UI can’t listen (invalid)'), { code: 'invalid' });
  return listenProxy({
    addresses: ['127.0.0.1'],
    port: route.port,
    secure: null,
    unreachable: pages.unreachable,
    decide: (req) => decideLocalUi(req, route),
  });
}
