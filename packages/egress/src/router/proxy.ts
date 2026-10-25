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
}

export interface RouterRoute {
  /** Lowercased `<slug>.localhost` or `<branch>.<slug>.localhost`, or the same under `.test` (Phase 3). */
  host: string;
  /** The site's port on 127.0.0.1, or null while it is stopped. */
  port: number | null;
  /** The link a stopped or unreachable site's page offers (the core's `sites.openSite` deep link), if any. */
  link: string | null;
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

type Decision =
  | { kind: 'refuse'; status: 400 | 414 | 421 }
  | { kind: 'page'; status: 404 | 503; page: PageText; link: string | null }
  | { kind: 'forward'; port: number; link: string | null };

const ENTITIES: Record<string, string> = { '&': 'amp', '<': 'lt', '>': 'gt', '"': 'quot', "'": '#39' };
const escapeHtml = (text: string): string => text.replace(/[&<>"']/g, (char) => `&${ENTITIES[char] ?? ''};`);

function renderPage(page: PageText, link: string | null): string {
  const title = escapeHtml(page.title);
  const action =
    link === null || page.linkText === undefined
      ? ''
      : `<p><a href="${escapeHtml(link)}">${escapeHtml(page.linkText)}</a></p>`;
  return (
    `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">` +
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

/**
 * The headers sent to the site: the client's end-to-end headers, Host as sent (Laravel builds URLs from it), then the
 * router's own `X-Forwarded-*`. Every `Forwarded` and `X-Forwarded-*` header the client sent (in any spelling) is
 * dropped first, so a page can't spoof them.
 */
function siteHeaders(
  req: http.IncomingMessage,
  routerPort: number,
  upgrade: boolean,
  secure: boolean,
): string[] {
  const headers = endToEnd(req.rawHeaders, connectionTokens(req.headers.connection), upgrade, true);
  if (upgrade) headers.push('Connection', 'Upgrade');
  // Node has removed the chunked framing; it frames the body again when this header is set.
  else if (req.headers['transfer-encoding'] !== undefined) headers.push('Transfer-Encoding', 'chunked');
  headers.push(
    'X-Forwarded-For',
    req.socket.remoteAddress ?? '127.0.0.1',
    'X-Forwarded-Proto',
    secure ? 'https' : 'http',
    'X-Forwarded-Host',
    req.headers.host ?? '',
    'X-Forwarded-Port',
    String(routerPort),
  );
  return headers;
}

function decide(
  req: http.IncomingMessage,
  routerPort: number,
  route: (host: string) => RouterRoute | undefined,
  pages: RouterPages,
  secure: boolean,
): Decision {
  const url = req.url ?? '';
  // Origin-form only: an absolute-form (`GET http://…`) or asterisk-form (`OPTIONS *`) target is a proxy request.
  if (!url.startsWith('/')) return { kind: 'refuse', status: 400 };
  if (url.length > MAX_URL_LENGTH) return { kind: 'refuse', status: 414 };
  const hosts = req.headersDistinct.host ?? [];
  if (hosts.length !== 1) return { kind: 'refuse', status: 400 };
  // Over TLS, Host must name the site the handshake's leaf is for.
  if (secure && hostParts(hosts[0] ?? '')?.name !== serverName(req.socket))
    return { kind: 'refuse', status: 421 };
  const name = siteName(hosts[0] ?? '', routerPort, secure);
  const found = name === null ? undefined : route(name);
  if (found === undefined) return { kind: 'page', status: 404, page: pages.unknown, link: null };
  if (found.port === null) return { kind: 'page', status: 503, page: pages.stopped, link: found.link };
  return { kind: 'forward', port: found.port, link: found.link };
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

function sendPage(res: http.ServerResponse, status: number, page: PageText, link: string | null): void {
  const body = renderPage(page, link);
  res.writeHead(status, { ...PAGE_HEADERS, 'Content-Length': Buffer.byteLength(body) }).end(body);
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
  decision: Extract<Decision, { kind: 'forward' }>,
  routerPort: number,
  pages: RouterPages,
  secure: boolean,
): void {
  connectSite(decision.port, (upstream) => {
    if (typeof upstream === 'number') return sendPage(res, upstream, pages.unreachable, decision.link);
    if (req.socket.destroyed) return void upstream.destroy();
    let outgoing: http.ClientRequest;
    try {
      outgoing = http.request({
        createConnection: () => upstream,
        method: req.method,
        path: req.url,
        headers: siteHeaders(req, routerPort, false, secure),
      });
    } catch {
      // Something Node's parser let through but its client refuses: never a reason for the router to stop.
      upstream.destroy();
      return refuse(res, 400);
    }
    outgoing.on('response', (incoming) => {
      const headers = endToEnd(
        incoming.rawHeaders,
        connectionTokens(incoming.headers.connection),
        false,
        false,
      );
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
      else sendPage(res, 502, pages.unreachable, decision.link);
    });
    // Ended with no answer (a 101 to a request that asked for no upgrade, say): the client isn't left waiting.
    outgoing.on('close', () => {
      if (!res.headersSent && !res.destroyed) sendPage(res, 502, pages.unreachable, decision.link);
    });
    // The client went away first: the site's side goes too.
    res.on('close', () => {
      if (!res.writableFinished) outgoing.destroy();
    });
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
function relayUpgrade(client: net.Socket, upstream: net.Socket, head: Buffer): void {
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
    if (SWITCHED.test(answer.toString('latin1', 0, answer.indexOf('\r\n')))) {
      if (head.length > 0) upstream.write(head);
      return splice(client, upstream);
    }
    // Refused: the rest of the site's answer goes back, and none of the client's bytes reach it.
    upstream.pipe(client);
    upstream.once('end', () => client.destroySoon());
  };
  upstream.on('data', onData);
}

function upgrade(
  req: http.IncomingMessage,
  socket: net.Socket,
  head: Buffer,
  decision: Decision,
  routerPort: number,
  secure: boolean,
): void {
  if (decision.kind !== 'forward') return refuse(socket, decision.status);
  connectSite(decision.port, (upstream) => {
    if (typeof upstream === 'number') return refuse(socket, upstream);
    if (socket.destroyed) return void upstream.destroy();
    const headers = siteHeaders(req, routerPort, true, secure);
    const lines = [];
    for (let index = 0; index + 1 < headers.length; index += 2)
      lines.push(`${headers[index]}: ${headers[index + 1]}\r\n`);
    // Node reads a request's head as latin1: written back the same way, every byte is the client's own.
    upstream.write(`${req.method} ${req.url} HTTP/1.1\r\n${lines.join('')}\r\n`, 'latin1');
    relayUpgrade(socket, upstream, head);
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
): Promise<LoopbackListener> {
  return listenRouter(port, route, pages, null);
}

/** The same router behind TLS (Phase 3 plan §3.2.3): `secure` gives each SNI name's leaf. */
export function listenLoopbackHttps(
  port: number,
  route: (host: string) => RouterRoute | undefined,
  pages: RouterPages,
  secure: SecureLookup,
): Promise<LoopbackListener> {
  return listenRouter(port, route, pages, secure);
}

async function listenRouter(
  port: number,
  route: (host: string) => RouterRoute | undefined,
  pages: RouterPages,
  secureLookup: SecureLookup | null,
): Promise<LoopbackListener> {
  const sockets = new Set<net.Socket>();
  const servers: (http.Server | https.Server)[] = [];
  let routerPort = port;
  const secure = secureLookup !== null;

  const createServer = () => {
    const options: http.ServerOptions = {
      maxHeaderSize: MAX_HEADER_BYTES,
      headersTimeout: HEADERS_TIMEOUT_MS,
      // Off, so long polling and slow uploads work; an idle socket still closes (setTimeout below).
      requestTimeout: 0,
    };
    const server =
      secureLookup === null
        ? http.createServer(options)
        : https.createServer({
            ...options,
            minVersion: 'TLSv1.2',
            ALPNProtocols: ['http/1.1'],
            SNICallback: (servername, done) => {
              const context = contextFor(secureLookup, servername);
              if (context) done(null, context);
              else done(new Error('No certificate for this name'));
            },
          });
    // A failed handshake (no leaf for the name, an old TLS version): the socket goes, the server stays.
    server.on('tlsClientError', (_error: Error, socket: net.Socket) => socket.destroy());
    server.keepAliveTimeout = KEEP_ALIVE_TIMEOUT_MS;
    server.maxConnections = MAX_CONNECTIONS;
    server.setTimeout(IDLE_TIMEOUT_MS);
    server.on('connection', (socket: net.Socket) => {
      sockets.add(socket);
      socket.once('close', () => sockets.delete(socket));
    });
    server.on('request', (req: http.IncomingMessage, res: http.ServerResponse) => {
      const decision = decide(req, routerPort, route, pages, secure);
      if (decision.kind === 'refuse') refuse(res, decision.status);
      else if (decision.kind === 'page') sendPage(res, decision.status, decision.page, decision.link);
      else forward(req, res, decision, routerPort, pages, secure);
    });
    server.on('upgrade', (req: http.IncomingMessage, socket: net.Socket, head: Buffer) => {
      // Node has handed the socket over: from here it has no error handler or idle timeout but these.
      socket.on('error', () => socket.destroy());
      socket.setTimeout(0);
      const websocket = (req.headers.upgrade ?? '').toLowerCase() === 'websocket';
      if (!websocket) return refuse(socket, 400);
      upgrade(req, socket, head, decide(req, routerPort, route, pages, secure), routerPort, secure);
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
      server.listen({ port: routerPort, host: address }, () => {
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

  const [ipv4, ipv6] = ADDRESSES;
  const first = createServer();
  await listen(first, ipv4);
  routerPort = (first.address() as net.AddressInfo).port;
  try {
    await listen(createServer(), ipv6);
  } catch (error) {
    // No IPv6 loopback on this system (or IPv6 off, as Linux can have it): 127.0.0.1 alone serves.
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'EADDRNOTAVAIL' && code !== 'EAFNOSUPPORT') {
      await closeAll();
      throw error;
    }
  }

  return {
    port: routerPort,
    address() {
      const bound = first.address() as net.AddressInfo | null;
      return bound === null ? null : { address: bound.address, port: bound.port };
    },
    close: closeAll,
  };
}
