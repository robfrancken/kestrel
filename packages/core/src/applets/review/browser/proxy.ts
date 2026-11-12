import { startBrowseProxy, type BrowseProxyOptions, type EgressGate } from '@suite/egress';

import type { BrowserDeps } from './service';

// Review Phase 3 plan §3.1.4 (REVIEW-18): the review windows' proxy as the core starts it, egress's startBrowseProxy
// judged by the core's own gate. The app's dev server (ELECTRON_RENDERER_URL, which main passes the core in a
// development run) is refused whatever a window lists, as main's filter refuses it.

/** The dev server's `host:port`, when `env` names one; none otherwise. */
function devServerOrigins(env: Record<string, string | undefined>): string[] {
  const url = URL.parse(env['ELECTRON_RENDERER_URL'] ?? '');
  if (url === null || (url.protocol !== 'http:' && url.protocol !== 'https:')) return [];
  return [`${url.hostname}:${url.port || (url.protocol === 'https:' ? '443' : '80')}`];
}

/** Starts the proxy for the first review window. `seams` are the tests' lookup and dial. */
export function reviewProxy(
  gate: EgressGate,
  env: Record<string, string | undefined>,
  seams: Pick<BrowseProxyOptions, 'lookup' | 'dial'> = {},
): BrowserDeps['startProxy'] {
  const refusedOrigins = devServerOrigins(env);
  return (onBlocked) => startBrowseProxy({ gate, refusedOrigins, onBlocked, ...seams });
}
