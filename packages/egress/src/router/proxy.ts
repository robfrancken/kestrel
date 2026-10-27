import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { pipeline } from 'node:stream';
import tls from 'node:tls';

import type { LoopbackListener } from '../loopback';

// The `*.localhost` router (sites design §7.2, sites Phase 2 plan §3.2): a reverse proxy on loopback that maps a
// request's Host to a running site's port and forwards it to 127.0.0.1 only, so it can never become an open proxy.
// It runs in the router's worker thread (worker.ts), which Node runs straight from this file in tests, so it imports
// only Node built-ins (and a type). It stays one file: a local import would need its `.ts` name, which every package
// that imports @suite/egress would then have to allow (TS5097). It logs nothing about requests.
//
// Phase 3 (plan §3.2.3, Q1) adds HTTPS: the same proxy behind TLS, with a leaf per name from the core. SNI picks the
// leaf (exactly, or one label under a wildcard), and a name with none fails the handshake: there is no default
// certificate. Host must then name the same site as SNI (421 otherwise), so one site's leaf never fronts another.
// `.test` names route as `.localhost` ones do: the core decides which names exist.
//
// A share's listener (plan §3.4, share/listener.ts) reuses this proxy core through listenProxy: the same limits,
// header filter, upgrade relay and pages, with its own decision for each request and one site behind it.
//
// Capture (capture and snapshot design §4.2, WP 13.20b): a forward with a `capture` target is recorded by the
// listener's CaptureSink (capture.ts, which the worker passes in): an `X-Request-Id` set after the header filter and on
// the answer, and both bodies teed as they stream. Without a target, the request is forwarded exactly as without
// capture.

/** One page's text, already localised by the core. */
export interface PageText {
  title: string;
  body: string;
  linkText?: string;
}

export interface RouterPages {
  /** A Host that names no site: 404. */
  unknown: PageText;
  /** A site that isn't running: 503. */
  stopped: PageText;
  /** A site that refused the connection (502) or didn't accept it within 5 s (504): starting or crashed. */
  unreachable: PageText;
  /** A share's visitor without its key: 403. Without it, the 403 has no body. */
  denied?: PageText;
  /** A suspended site still starting after the wait: 503, refreshing every 2 s. Without it, the stopped page. */
  starting?: PageText;
}

export interface RouterRoute {
  /** Lowercased `<slug>.localhost` or `<branch>.<slug>.localhost`, or the same under `.test` (Phase 3). */
  host: string;
  /** The site's port on 127.0.0.1, or null while it is stopped. */
  port: number | null;
  /** The link a stopped or unreachable site's page offers (the core's `sites.openSite` deep link), if any. */
  link: string | null;
  /** Phase 3 (plan §3.6): a suspended site, stopped for now; a request asks the core to start it, and waits. */
  wake?: boolean;
}

/** What the router tells its owner (Phase 3 plan §3.6). */
export interface RouterHooks {
  /** A request reached a suspended site: start it. Called once per wait, however many requests wait. */
  wake?(host: string): void;
  /** A request was forwarded to `host`: the activity the idle watch reads. */
  served?(host: string): void;
  /** How long a request waits for its site to start (default 30 s). */
  parkMs?: number;
  /** Records the requests of the sites whose capture is on; without it, nothing is recorded. */
  capture?: RouterCapture;
}

/** Who a forwarded request is recorded for (capture and snapshot design §3.1, §5.4). */
export interface CaptureTarget {
  siteId: string;
  via: 'router' | 'share';
  /** A share's visitor: the LAN peer's address, or 'tunnel'; null through the router. */
  visitor: string | null;
}

/** One forwarded request's recording. Each call only notes what passes: none delays the forwarding. */
export interface CaptureRecorder {
  /** `X-Request-Id`, on the forwarded request (after the header filter) and on the answer. */
  readonly requestId: string;
  /** The headers sent to the site (raw, name and value alternating). */
  request(rawHeaders: readonly string[]): void;
  /** A chunk of the request's body as it goes to the site. */
  requestChunk(chunk: Buffer): void;
  /** The answer's status and the headers sent back (raw); for a page the router answered itself, none. */
  response(status: number, rawHeaders: readonly string[]): void;
  responseChunk(chunk: Buffer): void;
  /** The exchange is over: `complete` is false when either side went away first. Later calls do nothing. */
  end(complete: boolean): void;
}

export interface CaptureSink {
  begin(req: http.IncomingMessage, target: CaptureTarget, secure: boolean, upgrade: boolean): CaptureRecorder;
}

/** The router's capture: who each host's requests are recorded for, and the sink that records them. */
export interface RouterCapture extends CaptureSink {
  /** Null when capture is off for the host's site, or it has none. */
  targetFor(host: string): CaptureTarget | null;
}

/** The router's listener, told when the routes change so the requests waiting on a site can go on. */
export interface RouterListener extends LoopbackListener {
  routesChanged(): void;
}

/** A leaf the core issued, for every name it covers (`shop.test`, `*.shop.test`, …): PEM. */
export interface RouterCert {
  names: string[];
  cert: string;
  key: string;
}

/** The secure context for exactly this lowercased name (or `*.<rest>`), if the core gave one. */
export type SecureLookup = (name: string) => tls.SecureContext | undefined;

const ADDRESSES = ['127.0.0.1', '::1'] as const;
/** The header block (431 above it); URLs (414 above it). */
const MAX_HEADER_BYTES = 16 * 1024;
const MAX_URL_LENGTH = 8 * 1024;
const HEADERS_TIMEOUT_MS = 30_000;
const KEEP_ALIVE_TIMEOUT_MS = 5_000;
const IDLE_TIMEOUT_MS = 120_000;
const MAX_CONNECTIONS = 512;
const CONNECT_TIMEOUT_MS = 5_000;
/** A TLS client that hasn't finished its handshake by then is dropped (Node's default is 120 s). */
const HANDSHAKE_TIMEOUT_MS = 10_000;

const PAGE_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
  'X-Content-Type-Options': 'nosniff',
  'Cache-Control': 'no-store',
};
const PAGE_STYLE =
  ':root{color-scheme:light dark}body{margin:0;font:16px/1.5 system-ui,sans-serif;background:Canvas;color:CanvasText}' +
  'main{max-width:36rem;margin:15vh auto;padding:0 1.5rem}h1{font-size:1.5rem;margin:0 0 .5rem}a{color:LinkText}';

/** Hop-by-hop headers (RFC 9110 §7.6.1), which a proxy never forwards. `Upgrade` is kept for an upgrade only. */
const HOP_BY_HOP = new Set(['connection', 'keep-alive', 'te', 'trailer', 'transfer-encoding', 'upgrade']);
/** Never dropped, even when `Connection` names them: a client could otherwise strip the Host or the body's framing. */
const END_TO_END = new Set(['host', 'content-length']);
/** {brand}'s own headers to a site: only a listener sets them, and only when it records or is a share. */
const SUITE_HEADERS = new Set(['x-request-id', 'x-suite-via']);
const REQUEST_ID = new Set(['x-request-id']);

/** Forwards a request to a site on 127.0.0.1. */
export interface Forward {
  kind: 'forward';
  /** The site's port on 127.0.0.1. */
  port: number;
  /** The link the unreachable page offers, if any. */
  link: string | null;
  /** `X-Forwarded-Proto`: what the visitor's browser speaks. */
  proto: 'http' | 'https';
  /** `X-Forwarded-Port`, or null for none: the port is then Host's own, or the scheme's default. */
  forwardedPort: number | null;
  /** Rewrites the client's raw headers before they are filtered and forwarded (a share drops its key cookie). */
  rewrite?: (rawHeaders: string[]) => string[];
  /**
   * The listener's own headers (a share's `X-Suite-Via`), set after the filter. With them, or with a capture target,
   * a client's `X-Request-Id` and `X-Suite-Via` never reach the site.
   */
  own?: readonly (readonly [string, string])[];
  /** Records the request for this site (capture.ts); absent, nothing is recorded. */
  capture?: CaptureTarget;
}

/** What a listener does with a request, decided before any byte reaches a site. */
export type Decision =
  | { kind: 'refuse'; status: 400 | 403 | 414 | 421 | 503 }
  | { kind: 'page'; status: 403 | 404 | 503; page: PageText; link: string | null; refresh?: number }
  | { kind: 'redirect'; location: string; cookie: string }
  | Forward
  /** Held until the promise says what to do: a request waiting for its suspended site. */
  | { kind: 'wait'; until: Promise<Decision> };

export interface ProxyOptions {
  /** Bound at one port: the first must bind; a later one is left out when the system lacks it (no IPv6 loopback). */
  addresses: readonly string[];
  /** 0 picks a free port. */
  port: number;
  /** TLS with each SNI name's leaf, or null for plain HTTP. */
  secure: SecureLookup | null;
  /** The page a site that doesn't answer gets (502, 504). */
  unreachable: PageText;
  /** What to do with a request, given the listener's own port; `upgrade` for a WebSocket's (never a redirect). */
  decide(req: http.IncomingMessage, port: number, upgrade: boolean): Decision;
  /** Records the forwards whose decision has a capture target. */
  capture?: CaptureSink | null;
}

const ENTITIES: Record<string, string> = { '&': 'amp', '<': 'lt', '>': 'gt', '"': 'quot', "'": '#39' };
const escapeHtml = (text: string): string => text.replace(/[&<>"']/g, (char) => `&${ENTITIES[char] ?? ''};`);

function renderPage(page: PageText, link: string | null, refresh?: number): string {
  const title = escapeHtml(page.title);
  const reload = refresh === undefined ? '' : `<meta http-equiv="refresh" content="${Math.trunc(refresh)}">`;
  const action =
    link === null || page.linkText === undefined
      ? ''
      : `<p><a href="${escapeHtml(link)}">${escapeHtml(page.linkText)}</a></p>`;
  return (
    `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">${reload}` +
    `<title>${title}</title><style>${PAGE_STYLE}</style></head>` +
    `<body><main><h1>${title}</h1><p>${escapeHtml(page.body)}</p>${action}</main></body></html>`
  );
}

/** A Host header's name and port: lowercased, trailing dot removed; null when it isn't a plain name. */
function hostParts(host: string): { name: string; port: number | null } | null {
  const match = /^([a-z0-9.-]+?)\.?(?::(\d{1,5}))?$/.exec(host.toLowerCase());
  if (match === null) return null;
  const [, name = '', port] = match;
  return { name, port: port === undefined ? null : Number(port) };
}

/**
 * The site name a Host header asks for, or null when it isn't a `*.localhost` or `*.test` name on the router's own
 * port (absent only on the scheme's default port: 80, or 443 over TLS).
 */
function siteName(host: string, routerPort: number, secure: boolean): string | null {
  const parts = hostParts(host);
  if (parts === null) return null;
  const portMatches = parts.port === null ? routerPort === (secure ? 443 : 80) : parts.port === routerPort;
  return portMatches && (parts.name.endsWith('.localhost') || parts.name.endsWith('.test'))
    ? parts.name
    : null;
}

/** The SNI name a TLS connection asked for, lowercased; null on plain HTTP or when none was sent. */
function serverName(socket: net.Socket): string | null {
  const name = socket instanceof tls.TLSSocket ? socket.servername : undefined;
  return typeof name === 'string' && name !== '' ? name.toLowerCase() : null;
}

/** The lowercased header names a `Connection` header lists. */
function connectionTokens(value: string | string[] | undefined): Set<string> {
  const joined = Array.isArray(value) ? value.join(',') : (value ?? '');
  return new Set(joined.split(',').map((token) => token.trim().toLowerCase()));
}

/**
 * `rawHeaders` without hop-by-hop headers and those `Connection` names. From a client (`fromClient`), also without its
 * forwarding headers, `Proxy` (httpoxy: PHP reads it as HTTP_PROXY), and any name with an underscore, as nginx drops
 * them: PHP and CGI map `_` and `-` to the same variable, so `X_Forwarded_For` would pass for `X-Forwarded-For`.
 */
function endToEnd(
  rawHeaders: string[],
  connection: Set<string>,
  keepUpgrade: boolean,
  fromClient: boolean,
): string[] {
  const kept: string[] = [];
  for (let index = 0; index + 1 < rawHeaders.length; index += 2) {
    const name = rawHeaders[index] ?? '';
    const lower = name.toLowerCase();
    // An upgrade's own `Connection: Upgrade` names the Upgrade header, which must still reach the site.
    const always = END_TO_END.has(lower) || (keepUpgrade && lower === 'upgrade');
    const hop = HOP_BY_HOP.has(lower) || lower.startsWith('proxy-') || connection.has(lower);
    const spoofable =
      lower.includes('_') || lower === 'proxy' || lower === 'forwarded' || lower.startsWith('x-forwarded-');
    if (always || !(hop || (fromClient && spoofable))) kept.push(name, rawHeaders[index + 1] ?? '');
  }
  return kept;
}

/** `rawHeaders` without the headers `names` (lowercase) lists. */
function without(rawHeaders: string[], names: ReadonlySet<string>): string[] {
  const kept: string[] = [];
  for (let index = 0; index + 1 < rawHeaders.length; index += 2)
    if (!names.has((rawHeaders[index] ?? '').toLowerCase()))
      kept.push(rawHeaders[index]!, rawHeaders[index + 1]!);
  return kept;
}

/**
 * The headers sent to the site: the client's end-to-end headers, Host as sent (Laravel builds URLs from it), then the
 * listener's own `X-Forwarded-*`. Every `Forwarded` and `X-Forwarded-*` header the client sent (in any spelling) is
 * dropped first, so a page can't spoof them. Then the listener's own headers and capture's `X-Request-Id` (`requestId`),
 * with any the client sent of those names gone.
 */
function siteHeaders(
  req: http.IncomingMessage,
  upgrade: boolean,
  target: Forward,
  requestId: string | null = null,
): string[] {
  const raw = target.rewrite ? target.rewrite(req.rawHeaders) : req.rawHeaders;
  const own = [...(target.own ?? []).flat(), ...(requestId === null ? [] : ['X-Request-Id', requestId])];
  const filtered = endToEnd(raw, connectionTokens(req.headers.connection), upgrade, true);
  const headers = own.length === 0 ? filtered : without(filtered, SUITE_HEADERS);
  if (upgrade) headers.push('Connection', 'Upgrade');
  // Node has removed the chunked framing; it frames the body again when this header is set.
  else if (req.headers['transfer-encoding'] !== undefined) headers.push('Transfer-Encoding', 'chunked');
  headers.push(
    'X-Forwarded-For',
    req.socket.remoteAddress ?? '127.0.0.1',
    'X-Forwarded-Proto',
    target.proto,
    'X-Forwarded-Host',
    req.headers.host ?? '',
  );
  if (target.forwardedPort !== null) headers.push('X-Forwarded-Port', String(target.forwardedPort));
  headers.push(...own);
  return headers;
}

/**
 * Why no listener proxies a request at all, or null: a target that isn't origin-form (`GET http://…` or `OPTIONS *` is
 * a proxy request), too long a URL, or not exactly one Host.
 */
export function malformed(req: http.IncomingMessage): 400 | 414 | null {
  const url = req.url ?? '';
  if (!url.startsWith('/')) return 400;
  if (url.length > MAX_URL_LENGTH) return 414;
  return (req.headersDistinct.host ?? []).length === 1 ? null : 400;
}

/** How long a request waits for a suspended site, and how many may wait for one. */
const PARK_MS = 30_000;
const MAX_PARKED = 32;

type ParkOutcome = RouterRoute | 'stopped' | 'starting';

/**
 * The requests waiting for suspended sites, by host: the first one asks to wake the site; each goes on once its route
 * has a port, gets the stopped page when its route no longer wakes, or the starting page after the wait. One whose
 * client went away gives its place back at once.
 */
function routeParker(route: (host: string) => RouterRoute | undefined, hooks: RouterHooks) {
  const waiting = new Map<string, Set<(outcome: ParkOutcome) => void>>();
  const parkMs = hooks.parkMs ?? PARK_MS;
  return {
    /** A wait for `host`'s site on the client's `socket`, or null when 32 already wait or the client went away. */
    park(host: string, socket: net.Socket): Promise<ParkOutcome> | null {
      if (socket.destroyed) return null;
      let held = waiting.get(host);
      if (held === undefined) {
        held = new Set();
        waiting.set(host, held);
        hooks.wake?.(host);
      }
      if (held.size >= MAX_PARKED) return null;
      const set = held;
      return new Promise((resolve) => {
        const gone = () => done('stopped');
        const done = (outcome: ParkOutcome) => {
          clearTimeout(timer);
          socket.off('close', gone);
          set.delete(done);
          if (set.size === 0 && waiting.get(host) === set) waiting.delete(host);
          resolve(outcome);
        };
        const timer = setTimeout(() => done('starting'), parkMs);
        socket.once('close', gone);
        set.add(done);
      });
    },
    release(): void {
      for (const [host, set] of [...waiting]) {
        const found = route(host);
        const outcome: ParkOutcome | null =
          found !== undefined && found.port !== null ? found : found?.wake === true ? null : 'stopped';
        if (outcome !== null) for (const done of [...set]) done(outcome);
      }
    },
    close(): void {
      for (const set of [...waiting.values()]) for (const done of [...set]) done('stopped');
    },
  };
}

type Parker = ReturnType<typeof routeParker>;

function decide(
  req: http.IncomingMessage,
  routerPort: number,
  route: (host: string) => RouterRoute | undefined,
  pages: RouterPages,
  secure: boolean,
  parker: Parker | null = null,
  hooks: RouterHooks = {},
): Decision {
  const status = malformed(req);
  if (status !== null) return { kind: 'refuse', status };
  const host = req.headers.host ?? '';
  // Over TLS, Host must name the site the handshake's leaf is for.
  if (secure && hostParts(host)?.name !== serverName(req.socket)) return { kind: 'refuse', status: 421 };
  const name = siteName(host, routerPort, secure);
  const found = name === null ? undefined : route(name);
  if (found === undefined) return { kind: 'page', status: 404, page: pages.unknown, link: null };
  const forwardTo = (target: RouterRoute & { port: number }): Decision => {
    hooks.served?.(target.host);
    const capture = hooks.capture?.targetFor(target.host) ?? null;
    return {
      kind: 'forward',
      port: target.port,
      link: target.link,
      proto: secure ? 'https' : 'http',
      forwardedPort: routerPort,
      ...(capture === null ? {} : { capture }),
    };
  };
  if (found.port !== null) return forwardTo({ ...found, port: found.port });
  const stopped: Decision = { kind: 'page', status: 503, page: pages.stopped, link: found.link };
  if (found.wake !== true || parker === null || name === null) return stopped;
  // A suspended site: ask to wake it, and hold the request until it can go on.
  const held = parker.park(name, req.socket);
  if (held === null) return { kind: 'refuse', status: 503 };
  return {
    kind: 'wait',
    until: held.then((outcome): Decision => {
      if (outcome === 'stopped') return stopped;
      if (outcome === 'starting')
        return { kind: 'page', status: 503, page: pages.starting ?? pages.stopped, link: null, refresh: 2 };
      return outcome.port === null ? stopped : forwardTo({ ...outcome, port: outcome.port });
    }),
  };
}

/** Connects to the site's port on 127.0.0.1: the socket, or the status to answer with (refused, or 5 s passed). */
function connectSite(port: number, done: (result: net.Socket | 502 | 504) => void): void {
  let socket: net.Socket;
  try {
    socket = net.connect({ host: '127.0.0.1', port });
  } catch {
    // A port Node refuses outright (out of range): the core's bug, never a reason for the router to stop.
    return done(502);
  }
  const timer = setTimeout(() => {
    socket.destroy();
    done(504);
  }, CONNECT_TIMEOUT_MS);
  const onError = () => {
    clearTimeout(timer);
    done(502);
  };
  socket.once('error', onError);
  socket.once('connect', () => {
    clearTimeout(timer);
    socket.off('error', onError);
    done(socket);
  });
}

function sendPage(
  res: http.ServerResponse,
  status: number,
  page: PageText,
  link: string | null,
  refresh?: number,
): void {
  const body = renderPage(page, link, refresh);
  res.writeHead(status, { ...PAGE_HEADERS, 'Content-Length': Buffer.byteLength(body) }).end(body);
}

/** A 302 that sets a cookie: a share trading the key in its URL for one. */
function redirect(res: http.ServerResponse, location: string, cookie: string): void {
  try {
    res.writeHead(302, {
      Location: location,
      'Set-Cookie': cookie,
      'Cache-Control': 'no-store',
      'Content-Length': 0,
    });
  } catch {
    // A target Node's parser let through but its header check refuses.
    return refuse(res, 400);
  }
  res.end();
}

/** A bare status with no body that ends the connection: for refusals, and on a raw (upgrade or CONNECT) socket. */
function refuse(target: http.ServerResponse | net.Socket, status: number): void {
  if (target instanceof http.ServerResponse) {
    target.writeHead(status, { Connection: 'close', 'Content-Length': 0 }).end();
    return;
  }
  target.end(
    `HTTP/1.1 ${status} ${http.STATUS_CODES[status] ?? ''}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
  );
  // The server keeps sockets half-open: without this, a client that never closes its side holds the connection.
  target.destroySoon();
}

function forward(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  decision: Forward,
  unreachable: PageText,
  recorder: CaptureRecorder | null,
): void {
  if (recorder !== null) res.once('close', () => recorder.end(res.writableFinished));
  const page = (status: number) => {
    recorder?.response(status, []);
    sendPage(res, status, unreachable, decision.link);
  };
  connectSite(decision.port, (upstream) => {
    if (typeof upstream === 'number') return page(upstream);
    if (req.socket.destroyed) return void upstream.destroy();
    let outgoing: http.ClientRequest;
    const headers = siteHeaders(req, false, decision, recorder?.requestId ?? null);
    try {
      outgoing = http.request({
        createConnection: () => upstream,
        method: req.method,
        path: req.url,
        headers,
      });
    } catch {
      // Something Node's parser let through but its client refuses: never a reason for the router to stop.
      upstream.destroy();
      return refuse(res, 400);
    }
    recorder?.request(headers);
    outgoing.on('response', (incoming) => {
      let headers = endToEnd(
        incoming.rawHeaders,
        connectionTokens(incoming.headers.connection),
        false,
        false,
      );
      if (recorder !== null) {
        // The app's own value never reaches the client: the id is the router's.
        headers = [...without(headers, REQUEST_ID), 'X-Request-Id', recorder.requestId];
        recorder.response(incoming.statusCode ?? 502, headers);
        incoming.on('data', (chunk: Buffer) => recorder.responseChunk(chunk));
      }
      try {
        res.writeHead(incoming.statusCode ?? 502, incoming.statusMessage, headers);
      } catch {
        incoming.destroy();
        return void res.destroy();
      }
      pipeline(incoming, res, () => undefined);
    });
    outgoing.on('error', () => {
      if (res.headersSent) res.destroy();
      else page(502);
    });
    // Ended with no answer (a 101 to a request that asked for no upgrade, say): the client isn't left waiting.
    outgoing.on('close', () => {
      if (!res.headersSent && !res.destroyed) page(502);
    });
    // The client went away first: the site's side goes too.
    res.on('close', () => {
      if (!res.writableFinished) outgoing.destroy();
    });
    // Capture only watches the chunks go by: pipeline's backpressure paces the request as without it.
    if (recorder !== null) req.on('data', (chunk: Buffer) => recorder.requestChunk(chunk));
    // Streams both ways with backpressure; nothing is buffered, so bodies have no size cap here.
    pipeline(req, outgoing, () => undefined);
  });
}

/** Pipes two sockets into each other until either side closes or fails. */
function splice(a: net.Socket, b: net.Socket): void {
  const destroy = () => {
    a.destroy();
    b.destroy();
  };
  for (const socket of [a, b]) socket.on('error', destroy).on('close', destroy);
  a.pipe(b);
  b.pipe(a);
}

/** A site's answer that switches protocols. */
const SWITCHED = /^HTTP\/1\.[01] 101(?: |$)/;

/**
 * Passes the site's answer to an upgrade back, and the client's bytes (those after its request head included) on only
 * once that answer is 101: a site that refuses the upgrade never becomes a raw tunnel to whatever the client sends.
 */
function relayUpgrade(
  client: net.Socket,
  upstream: net.Socket,
  head: Buffer,
  onAnswer: (status: number) => void,
): void {
  let answer = Buffer.alloc(0);
  let waiting = true;
  const fail = () => {
    client.destroy();
    upstream.destroy();
  };
  client.on('error', fail).on('close', fail);
  upstream.on('error', fail).on('close', () => waiting && fail());
  const onData = (chunk: Buffer) => {
    answer = Buffer.concat([answer, chunk]);
    const end = answer.indexOf('\r\n\r\n');
    if (end === -1) return void (answer.length > MAX_HEADER_BYTES && fail());
    waiting = false;
    upstream.pause();
    upstream.off('data', onData);
    client.write(answer);
    const statusLine = answer.toString('latin1', 0, answer.indexOf('\r\n'));
    onAnswer(Number(/^HTTP\/1\.[01] (\d{3})/.exec(statusLine)?.[1] ?? 502));
    if (SWITCHED.test(statusLine)) {
      if (head.length > 0) upstream.write(head);
      return splice(client, upstream);
    }
    // Refused: the rest of the site's answer goes back, and none of the client's bytes reach it.
    upstream.pipe(client);
    upstream.once('end', () => client.destroySoon());
  };
  upstream.on('data', onData);
}

/** A WebSocket's upgrade: one record, its request and the answer's status, and none of the frames. */
function upgrade(
  req: http.IncomingMessage,
  socket: net.Socket,
  head: Buffer,
  decision: Exclude<Decision, { kind: 'wait' }>,
  sink: CaptureSink | null,
  secure: boolean,
): void {
  if (decision.kind === 'redirect') return refuse(socket, 400);
  if (decision.kind !== 'forward') return refuse(socket, decision.status);
  const recorder =
    decision.capture !== undefined && sink !== null ? sink.begin(req, decision.capture, secure, true) : null;
  if (recorder !== null) socket.once('close', () => recorder.end(false));
  const answered = (status: number) => {
    recorder?.response(status, []);
    recorder?.end(true);
  };
  connectSite(decision.port, (upstream) => {
    if (typeof upstream === 'number') {
      answered(upstream);
      return refuse(socket, upstream);
    }
    if (socket.destroyed) return void upstream.destroy();
    const headers = siteHeaders(req, true, decision, recorder?.requestId ?? null);
    recorder?.request(headers);
    const lines = [];
    for (let index = 0; index + 1 < headers.length; index += 2)
      lines.push(`${headers[index]}: ${headers[index + 1]}\r\n`);
    // Node reads a request's head as latin1: written back the same way, every byte is the client's own.
    upstream.write(`${req.method} ${req.url} HTTP/1.1\r\n${lines.join('')}\r\n`, 'latin1');
    relayUpgrade(socket, upstream, head, answered);
  });
}

/** Secure contexts by lowercased name from the core's leaves; a leaf that doesn't parse is left out, never fatal. */
export function secureContexts(certs: readonly RouterCert[]): Map<string, tls.SecureContext> {
  const contexts = new Map<string, tls.SecureContext>();
  for (const { names, cert, key } of certs) {
    let context: tls.SecureContext;
    try {
      context = tls.createSecureContext({ cert, key, minVersion: 'TLSv1.2' });
    } catch {
      continue;
    }
    for (const name of names) contexts.set(name.toLowerCase(), context);
  }
  return contexts;
}

/** The leaf for an SNI name: its own, else a wildcard one label up. A name with neither fails the handshake. */
function contextFor(secure: SecureLookup, servername: string): tls.SecureContext | undefined {
  const name = servername.toLowerCase();
  const dot = name.indexOf('.');
  return secure(name) ?? (dot > 0 ? secure(`*${name.slice(dot)}`) : undefined);
}

/**
 * The router on 127.0.0.1 (`port` 0 picks a free one) and on [::1] at the same port when the system has IPv6 loopback
 * (Chrome tries ::1 first for `*.localhost`). `route` maps a lowercased `*.localhost` name to its site. Rejects with
 * Node's error (EADDRINUSE, EACCES) when either address can't be bound. `close()` also ends every open connection.
 */
export function listenLoopbackHttp(
  port: number,
  route: (host: string) => RouterRoute | undefined,
  pages: RouterPages,
  hooks: RouterHooks = {},
): Promise<RouterListener> {
  return listenRouter(port, route, pages, null, hooks);
}

/** The same router behind TLS (Phase 3 plan §3.2.3): `secure` gives each SNI name's leaf. */
export function listenLoopbackHttps(
  port: number,
  route: (host: string) => RouterRoute | undefined,
  pages: RouterPages,
  secure: SecureLookup,
  hooks: RouterHooks = {},
): Promise<RouterListener> {
  return listenRouter(port, route, pages, secure, hooks);
}

async function listenRouter(
  port: number,
  route: (host: string) => RouterRoute | undefined,
  pages: RouterPages,
  secure: SecureLookup | null,
  hooks: RouterHooks,
): Promise<RouterListener> {
  const parker = routeParker(route, hooks);
  const listener = await listenProxy({
    addresses: ADDRESSES,
    port,
    secure,
    unreachable: pages.unreachable,
    decide: (req, routerPort) => decide(req, routerPort, route, pages, secure !== null, parker, hooks),
    capture: hooks.capture ?? null,
  });
  return {
    port: listener.port,
    address: () => listener.address(),
    routesChanged: () => parker.release(),
    close() {
      parker.close();
      return listener.close();
    },
  };
}

/**
 * The proxy core every listener shares: a server per address at one port, with the limits, the header filter, the
 * upgrade relay and the pages, and `decide` choosing what each request gets. Rejects with Node's error (EADDRINUSE,
 * EACCES, EADDRNOTAVAIL) when the first address can't be bound. `close()` also ends every open connection.
 */
export async function listenProxy(options: ProxyOptions): Promise<LoopbackListener> {
  const { secure: secureLookup, unreachable } = options;
  const sink = options.capture ?? null;
  const secure = secureLookup !== null;
  const sockets = new Set<net.Socket>();
  const servers: (http.Server | https.Server)[] = [];
  let boundPort = options.port;

  const createServer = () => {
    const limits: http.ServerOptions = {
      maxHeaderSize: MAX_HEADER_BYTES,
      headersTimeout: HEADERS_TIMEOUT_MS,
      // Off, so long polling and slow uploads work; an idle socket still closes (setTimeout below).
      requestTimeout: 0,
    };
    const server =
      secureLookup === null
        ? http.createServer(limits)
        : https.createServer({
            ...limits,
            minVersion: 'TLSv1.2',
            handshakeTimeout: HANDSHAKE_TIMEOUT_MS,
            ALPNProtocols: ['http/1.1'],
            SNICallback: (servername, done) => {
              const context = contextFor(secureLookup, servername);
              if (context) done(null, context);
              else done(new Error('No certificate for this name'));
            },
          });
    // A failed handshake (no leaf for the name, an old TLS version): the socket goes, the server stays.
    server.on('tlsClientError', (_error: Error, socket: net.Socket) => socket.destroy());
    // TLS 1.2 renegotiation is refused: the client's attempt ends its connection.
    server.on('secureConnection', (socket: tls.TLSSocket) => socket.disableRenegotiation());
    server.keepAliveTimeout = KEEP_ALIVE_TIMEOUT_MS;
    server.maxConnections = MAX_CONNECTIONS;
    server.setTimeout(IDLE_TIMEOUT_MS);
    server.on('connection', (socket: net.Socket) => {
      sockets.add(socket);
      socket.once('close', () => sockets.delete(socket));
    });
    server.on('request', (req: http.IncomingMessage, res: http.ServerResponse) => {
      const respond = (decision: Decision): void => {
        // A held request whose client went away is dropped.
        if (decision.kind === 'wait')
          return void decision.until.then((next) => (res.destroyed ? undefined : respond(next)));
        if (decision.kind === 'refuse') refuse(res, decision.status);
        else if (decision.kind === 'page')
          sendPage(res, decision.status, decision.page, decision.link, decision.refresh);
        else if (decision.kind === 'redirect') redirect(res, decision.location, decision.cookie);
        else {
          const target = decision.capture;
          const recorder =
            target !== undefined && sink !== null ? sink.begin(req, target, secure, false) : null;
          forward(req, res, decision, unreachable, recorder);
        }
      };
      respond(options.decide(req, boundPort, false));
    });
    server.on('upgrade', (req: http.IncomingMessage, socket: net.Socket, head: Buffer) => {
      // Node has handed the socket over: from here it has no error handler or idle timeout but these.
      socket.on('error', () => socket.destroy());
      socket.setTimeout(0);
      const websocket = (req.headers.upgrade ?? '').toLowerCase() === 'websocket';
      if (!websocket) return refuse(socket, 400);
      const respond = (decision: Decision): void => {
        if (decision.kind === 'wait')
          return void decision.until.then((next) => (socket.destroyed ? undefined : respond(next)));
        upgrade(req, socket, head, decision, sink, secure);
      };
      respond(options.decide(req, boundPort, true));
    });
    server.on('connect', (_req: http.IncomingMessage, socket: net.Socket) => {
      socket.on('error', () => socket.destroy());
      refuse(socket, 405);
    });
    servers.push(server);
    return server;
  };

  const listen = (server: http.Server | https.Server, address: string) =>
    new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen({ port: boundPort, host: address }, () => {
        server.off('error', reject);
        // An accept that fails later (EMFILE) is the server's to retry, never a reason for the worker to crash.
        server.on('error', () => undefined);
        resolve();
      });
    });

  const close = async () => {
    await Promise.all(
      servers.map(
        (server) =>
          new Promise<void>((resolve) => {
            if (!server.listening) return resolve();
            server.close(() => resolve());
          }),
      ),
    );
  };
  const closeAll = async () => {
    const closing = close();
    for (const socket of sockets) socket.destroy();
    await closing;
  };

  const [address = '127.0.0.1', ...more] = options.addresses;
  const first = createServer();
  await listen(first, address);
  boundPort = (first.address() as net.AddressInfo).port;
  for (const next of more) {
    try {
      await listen(createServer(), next);
    } catch (error) {
      // No IPv6 loopback on this system (or IPv6 off, as Linux can have it): 127.0.0.1 alone serves.
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'EADDRNOTAVAIL' && code !== 'EAFNOSUPPORT') {
        await closeAll();
        throw error;
      }
    }
  }

  return {
    port: boundPort,
    address() {
      const bound = first.address() as net.AddressInfo | null;
      return bound === null ? null : { address: bound.address, port: bound.port };
    },
    close: closeAll,
  };
}
