import { suiteError, type EgressPurpose } from '@suite/contracts';

import { isLoopback } from './loopback';
import type { Target } from './rules';

// The gate's fetch (suite principles §3.2). Redirects are followed here, not by fetch, so every hop is checked and
// recorded before anything connects to it. Errors never carry the URL: it can hold a path, a token or credentials.
// A server can't aim it at this machine: a hop to loopback after one that wasn't is refused, and `localhost` is
// pinned to 127.0.0.1 rather than resolved. Nor can it carry a request's body to another origin (ROB-179). A caller
// that sends a key no other host may see (the AI providers, WP 5.16) follows no redirect at all, and is admitted only
// by its own rules.

const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 5;
/**
 * Headers a redirect to another origin must not carry: those fetch itself drops, and the API keys providers take in
 * their own header (Anthropic's `x-api-key`, Azure OpenAI's `api-key`).
 */
const CREDENTIAL_HEADERS = ['authorization', 'cookie', 'proxy-authorization', 'x-api-key', 'api-key'];

export interface FetchOptions {
  /** 'error': a 3xx answer is cancelled unread and becomes IO_ERROR, and no second request is made. */
  redirect?: 'follow' | 'error';
  /**
   * Each hop is admitted by `purpose.source`'s own rules alone, as checkOwn() does: another owner's rule for the same
   * host never covers it, and loopback isn't exempt.
   */
  ownRulesOnly?: boolean;
}

interface Gate {
  admit: (target: Target, purpose: EgressPurpose) => void;
  admitOwn: (target: Target, purpose: EgressPurpose) => void;
  refuse: (target: Target, purpose: EgressPurpose) => never;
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

/** The only parts of a caller's request passed on: never `dispatcher`, `redirect` or another undici option. */
function requestOf(init: RequestInit): RequestInit {
  return {
    ...(init.method === undefined ? {} : { method: init.method }),
    ...(init.headers === undefined ? {} : { headers: init.headers }),
    ...(init.body === undefined || init.body === null ? {} : { body: init.body }),
    ...(init.signal === undefined || init.signal === null ? {} : { signal: init.signal }),
  };
}

/** The URL fetch connects to: `localhost` pinned to 127.0.0.1, so no resolver can send it elsewhere. */
function pinned(url: URL): URL {
  if (url.hostname !== 'localhost') return url;
  const pin = new URL(url);
  pin.hostname = '127.0.0.1';
  return pin;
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
  options: FetchOptions = {},
): Promise<Response> {
  const admit = options.ownRulesOnly === true ? gate.admitOwn : gate.admit;
  let current = parse(url);
  let request = requestOf(init);
  /** The hop before `current`; null on the first. */
  let previous: URL | null = null;
  for (let redirects = 0; ; redirects++) {
    if (current.username !== '' || current.password !== '')
      throw suiteError('INVALID_INPUT', 'A URL with a user name or password in it is not fetched');
    if (current.protocol !== 'https:' && current.protocol !== 'http:')
      throw suiteError('INVALID_INPUT', 'Only https URLs are fetched');
    const secure = current.protocol === 'https:';
    const port = current.port === '' ? (secure ? 443 : 80) : Number(current.port);
    // Recorded as https: the ledger's protocol for web requests. Plain http never leaves the machine.
    const target: Target = { host: current.hostname, port, protocol: 'https' };
    const loopback = isLoopback(current.hostname);
    // Each refusal is recorded as a blocked attempt, so the ledger shows every hop, followed or not.
    if (previous !== null) {
      // A server outside this machine can't send the request to a service on it.
      if (loopback && !isLoopback(previous.hostname)) gate.refuse(target, purpose);
      // Nor take its body to another origin (a 307 or 308, or a 301 or 302 of anything but a POST).
      if (current.origin !== previous.origin && request.body !== undefined) gate.refuse(target, purpose);
    }
    if (!secure && !loopback) gate.refuse(target, purpose);
    admit(target, purpose);
    const response = await fetch(pinned(current), { ...request, redirect: 'manual' });
    if (options.redirect === 'error' && response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      throw suiteError('IO_ERROR', `${current.hostname} answered with a redirect`);
    }
    const location = response.headers.get('location');
    if (!REDIRECTS.has(response.status) || location === null) return response;
    await response.body?.cancel();
    if (redirects === MAX_REDIRECTS) throw suiteError('IO_ERROR', `More than ${MAX_REDIRECTS} redirects`);
    const next = parse(location, current);
    request = redirected(request, response.status, current, next);
    previous = current;
    current = next;
  }
}
