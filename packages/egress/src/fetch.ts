import { suiteError, type EgressPurpose } from '@suite/contracts';

import { isLoopback } from './loopback';
import type { Target } from './rules';

// The gate's fetch (suite principles §3.2). Redirects are followed here, not by fetch, so every hop is checked and
// recorded before anything connects to it. Errors never carry the URL: it can hold a path, a token or credentials.

const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 5;
/** Headers a redirect to another origin must not carry (as fetch itself drops them). */
const CREDENTIAL_HEADERS = ['authorization', 'cookie', 'proxy-authorization'];

interface Gate {
  admit(target: Target, purpose: EgressPurpose): void;
  refuse(target: Target, purpose: EgressPurpose): never;
}

function parse(url: string | URL, base?: URL): URL {
  try {
    return new URL(url, base);
  } catch {
    throw suiteError(
      'INVALID_INPUT',
      base === undefined ? 'Not a valid URL' : 'A redirect pointed to an invalid URL',
    );
  }
}

/** The request for the next hop: what fetch's own redirect handling would send. */
function redirected(init: RequestInit, status: number, from: URL, to: URL): RequestInit {
  const next: RequestInit = { ...init };
  const method = (init.method ?? 'GET').toUpperCase();
  if (status === 303 ? method !== 'HEAD' : (status === 301 || status === 302) && method === 'POST') {
    next.method = 'GET';
    delete next.body;
  }
  if (to.origin !== from.origin && init.headers !== undefined) {
    const headers = new Headers(init.headers);
    for (const name of CREDENTIAL_HEADERS) headers.delete(name);
    next.headers = headers;
  }
  return next;
}

export async function gatedFetch(
  url: string,
  init: RequestInit,
  purpose: EgressPurpose,
  gate: Gate,
): Promise<Response> {
  let current = parse(url);
  let request = init;
  for (let redirects = 0; ; redirects++) {
    if (current.username !== '' || current.password !== '')
      throw suiteError('INVALID_INPUT', 'A URL with a user name or password in it is not fetched');
    if (current.protocol !== 'https:' && current.protocol !== 'http:')
      throw suiteError('INVALID_INPUT', 'Only https URLs are fetched');
    const secure = current.protocol === 'https:';
    const port = current.port === '' ? (secure ? 443 : 80) : Number(current.port);
    // Recorded as https: the ledger's protocol for web requests. Plain http never leaves the machine.
    const target: Target = { host: current.hostname, port, protocol: 'https' };
    if (!secure && !isLoopback(current.hostname)) gate.refuse(target, purpose);
    gate.admit(target, purpose);
    const response = await fetch(current, { ...request, redirect: 'manual' });
    const location = response.headers.get('location');
    if (!REDIRECTS.has(response.status) || location === null) return response;
    await response.body?.cancel();
    if (redirects === MAX_REDIRECTS) throw suiteError('IO_ERROR', `More than ${MAX_REDIRECTS} redirects`);
    const next = parse(location, current);
    request = redirected(request, response.status, current, next);
    current = next;
  }
}
