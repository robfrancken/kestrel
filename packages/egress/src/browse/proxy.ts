import { createHash, timingSafeEqual } from 'node:crypto';
import dns from 'node:dns';
import http from 'node:http';
import net from 'node:net';
import type { Duplex } from 'node:stream';

import { BROWSER_HOST_PATTERN, type EgressPurpose } from '@suite/contracts';

import type { EgressGate } from '../gate';
import { normalizeHost } from '../rules';
import {
  isLoopbackHost,
  isNeverReached,
  isNonPublic,
  loopbackAddress,
  originKey,
  originRefuser,
} from './address';

// The review window's proxy (review Phase 3 plan §3.1.4, review focus 1 and 2): an HTTP proxy on 127.0.0.1 that every
// connection of every review window goes through. Chromium answers its Basic challenge with the window's credentials.
// A request then reaches:
// - loopback only at the window's own origins (`host:port`), `*.localhost` pinned to 127.0.0.1, with `Host` set to the
//   authority it checked, so a page can't reach another site behind the router;
// - any other host only over https (CONNECT), by the window's own gate rules (`checkOwn`), at an address the proxy
//   resolved and checked itself: never this machine or the LAN for a name, never link-local or reserved at all.
// It logs nothing about a request; the gate's ledger lists host and port.

const REALM = 'Basic realm="review window"';
const LOOKUP_MS = 5_000;

export interface BrowseWindow {
  id: string; // the review window's browserId: its egress source's id
  username: string;
  password: string; // never logged or put in a message
  loopback: readonly string[]; // `host:port` loopback origins it may reach
}

export interface BrowseProxyOptions {
  gate: EgressGate;
  /** A name's addresses; default: the system resolver (all of them). */
  lookup?: (host: string) => Promise<string[]>;
  /** Connects to a checked address; default: a TCP connection. Tests map addresses to loopback servers. */
  dial?: (address: string, port: number) => net.Socket;
  /** What a window's page tried to reach and was refused: the core lists it in the window's strip. */
  onBlocked?: (windowId: string, target: { host: string; port: number }) => void;
  /**
   * `host:port` origins no window reaches, whatever its list says: the app's dev server. A loopback one is refused at
   * every loopback name and address, which all reach the same server.
   */
  refusedOrigins?: readonly string[];
  /** Upstream connections per window (default 256), and how long one may sit idle (default 5 minutes). */
  maxSockets?: number;
  idleMs?: number;
}

export interface BrowseProxy {
  readonly port: number;
  /** Adds a window, or replaces one with the same id. */
  open(window: BrowseWindow): void;
  /** The window's loopback origins changed (the tester allowed one). */
  update(windowId: string, loopback: readonly string[]): void;
  /** Forgets a window and destroys its connections. */
  close(windowId: string): void;
  stop(): Promise<void>;
}

interface Entry {
  window: BrowseWindow;
  digest: Buffer;
  loopback: Set<string>;
  purpose: EgressPurpose;
  /** Upstream connections, counted against maxSockets with the lookups still waiting, and the clients they serve. */
  upstream: Set<net.Socket>;
  waiting: number;
  clients: Set<Duplex>;
}

interface Authority {
  host: string; // lowercased, as written (IPv6 bracketed)
  port: number;
}

type Verdict = { address: string } | { refused: 403 | 503 };

const digestOf = (text: string): Buffer => createHash('sha256').update(text, 'utf8').digest();

/** `host:port` origins as LoopbackOriginSchema writes them, parsed strictly; one that doesn't parse is left out. */
function parseOrigins(origins: readonly string[]): Authority[] {
  return origins.flatMap((origin) => {
    const parsed = parseAuthority(origin, null);
    return parsed === null ? [] : [parsed];
  });
}

/** `host:port` origins as the keys (`originKey`) a request's host and port are looked up by. */
export const originKeys = (origins: readonly string[]): Set<string> =>
  new Set(parseOrigins(origins).map(({ host, port }) => originKey(host, port)));

/** A host name or IP literal and a port from 1 to 65535, strictly; `defaultPort` when the port is left out. */
function parseAuthority(text: string, defaultPort: number | null): Authority | null {
  const match = /^(\[[0-9a-f:.]+\]|[^:[\]@/?#\s]+)(?::([1-9]\d{0,4}))?$/i.exec(text);
  if (!match) return null;
  const host = (match[1] ?? '').toLowerCase();
  const port = match[2] === undefined ? defaultPort : Number(match[2]);
  if (port === null || port > 65_535) return null;
  if (host.startsWith('[')) return net.isIPv6(host.slice(1, -1)) ? { host, port } : null;
  return BROWSER_HOST_PATTERN.test(host) ? { host, port } : null;
}

/** An absolute-form `http://authority/path` target: its authority and its origin-form path; null for anything else. */
function parseAbsolute(target: string): { authority: Authority; path: string } | null {
  const match = /^http:\/\/([^/?#]*)([/?][^#\s]*)?$/i.exec(target);
  if (!match) return null;
  const authority = parseAuthority(match[1] ?? '', 80);
  if (authority === null) return null;
  const rest = match[2] ?? '/';
  return { authority, path: rest.startsWith('?') ? `/${rest}` : rest };
}

/** Headers that belong to one hop: never forwarded either way. */
const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authorization',
  'proxy-authenticate',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

/** `raw` (Node's rawHeaders) without hop-by-hop headers, those `Connection` names, and `drop`. */
function forwardable(raw: readonly string[], drop: readonly string[] = []): [string, string][] {
  const named = new Set(drop);
  for (let i = 0; i < raw.length; i += 2)
    if (raw[i]?.toLowerCase() === 'connection')
      for (const token of (raw[i + 1] ?? '').split(',')) named.add(token.trim().toLowerCase());
  const kept: [string, string][] = [];
  for (let i = 0; i < raw.length; i += 2) {
    const name = raw[i] ?? '';
    const lower = name.toLowerCase();
    if (!HOP_BY_HOP.has(lower) && !named.has(lower)) kept.push([name, raw[i + 1] ?? '']);
  }
  return kept;
}

async function systemLookup(host: string): Promise<string[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('timeout')), LOOKUP_MS);
  });
  try {
    const found = await Promise.race([dns.promises.lookup(host, { all: true, verbatim: true }), late]);
    return found.map((entry) => entry.address);
  } finally {
    clearTimeout(timer);
  }
}

const STATUS_TEXT = {
  400: 'Bad Request',
  403: 'Forbidden',
  407: 'Proxy Authentication Required',
  502: 'Bad Gateway',
  503: 'Service Unavailable',
} as const;

/** An answer on a raw socket (CONNECT, or a request the parser refused), then the end of it. */
function refuseRaw(socket: Duplex, status: keyof typeof STATUS_TEXT, headers: string[] = []): void {
  socket.end(
    [
      `HTTP/1.1 ${status} ${STATUS_TEXT[status]}`,
      'Connection: close',
      'Content-Length: 0',
      ...headers,
      '',
      '',
    ].join('\r\n'),
  );
}

export async function startBrowseProxy(options: BrowseProxyOptions): Promise<BrowseProxy> {
  const { gate } = options;
  const lookup = options.lookup ?? systemLookup;
  const dial = options.dial ?? ((address, port) => net.connect({ host: address, port }));
  const maxSockets = options.maxSockets ?? 256;
  const idleMs = options.idleMs ?? 5 * 60_000;
  const refuses = originRefuser(parseOrigins(options.refusedOrigins ?? []));
  const windows = new Map<string, Entry>();
  const byUser = new Map<string, Entry>();

  /** The window whose credentials a request carries, compared in constant time; null otherwise. */
  function authorize(header: string | undefined): Entry | null {
    const match = /^Basic ([A-Za-z0-9+/=]{1,512})$/.exec(header?.trim() ?? '');
    if (!match) return null;
    const decoded = Buffer.from(match[1] ?? '', 'base64').toString('utf8');
    const colon = decoded.indexOf(':');
    if (colon < 0) return null;
    const entry = byUser.get(decoded.slice(0, colon));
    const given = digestOf(decoded.slice(colon + 1));
    // Compared even for an unknown user name, so the answer takes as long either way.
    const equal = timingSafeEqual(given, entry?.digest ?? digestOf(''));
    return entry !== undefined && equal ? entry : null;
  }

  function blocked(entry: Entry, authority: Authority): Verdict {
    options.onBlocked?.(entry.window.id, { host: normalizeHost(authority.host), port: authority.port });
    return { refused: 403 };
  }

  /** Where a window's request may go, or why not. `secure`: a CONNECT tunnel; plain http otherwise. */
  async function judge(entry: Entry, authority: Authority, secure: boolean): Promise<Verdict> {
    const host = normalizeHost(authority.host);
    const { port } = authority;
    if (entry.upstream.size + entry.waiting >= maxSockets) return { refused: 503 };
    if (refuses(host, port)) return blocked(entry, authority);
    if (isLoopbackHost(host)) {
      if (!entry.loopback.has(originKey(host, port))) return blocked(entry, authority);
      return { address: loopbackAddress(host) };
    }
    // Plain http never leaves the machine.
    if (!secure) return blocked(entry, authority);
    const target = { host, port, protocol: 'https' as const };
    /** The window's own rules cover it: asked again after a lookup, which the window may not outlive. */
    const covered = (): boolean => {
      try {
        gate.checkOwn(target, entry.purpose);
        return true;
      } catch {
        return false;
      }
    };
    if (!covered()) return blocked(entry, authority);
    let address: string;
    if (net.isIP(host) !== 0) {
      if (isNeverReached(host)) return blocked(entry, authority);
      address = host;
    } else {
      // The lookup holds one of the window's sockets, so a page can't wait out the cap.
      entry.waiting++;
      const addresses = await lookup(host)
        .catch(() => [])
        .finally(() => entry.waiting--);
      if (windows.get(entry.window.id) !== entry) return { refused: 403 };
      // Every address is checked, so an allowed name can't be rebound to this machine or the LAN.
      if (addresses.length === 0 || addresses.some(isNonPublic) || !covered())
        return blocked(entry, authority);
      address = addresses[0] ?? '';
    }
    try {
      gate.noteUse(target, entry.purpose);
    } catch {
      return blocked(entry, authority);
    }
    return { address };
  }

  /**
   * Dials a checked address for `entry`, counted, idle-limited and destroyed with its window. A tunnel's client goes
   * with its upstream; a forwarded request's client connection stays for its next request.
   */
  function open(entry: Entry, address: string, port: number, client: Duplex, tunnel: boolean): net.Socket {
    const upstream = dial(address, port);
    entry.upstream.add(upstream);
    entry.clients.add(client);
    upstream.setTimeout(idleMs, () => {
      upstream.destroy();
      client.destroy();
    });
    upstream.once('close', () => {
      entry.upstream.delete(upstream);
      entry.clients.delete(client);
      if (tunnel) client.destroy();
    });
    client.once('close', () => upstream.destroy());
    return upstream;
  }

  async function onConnect(req: http.IncomingMessage, client: Duplex, head: Buffer): Promise<void> {
    client.on('error', () => client.destroy());
    const entry = authorize(req.headers['proxy-authorization']);
    if (entry === null) return refuseRaw(client, 407, [`Proxy-Authenticate: ${REALM}`]);
    const authority = parseAuthority(req.url ?? '', null);
    if (authority === null) return refuseRaw(client, 400);
    const verdict = await judge(entry, authority, true);
    if ('refused' in verdict) return refuseRaw(client, verdict.refused);
    const upstream = open(entry, verdict.address, authority.port, client, true);
    if (client instanceof net.Socket) client.setTimeout(idleMs, () => upstream.destroy());
    let established = false;
    upstream.once('error', () => {
      if (!established) refuseRaw(client, 502);
      upstream.destroy();
    });
    upstream.once('connect', () => {
      established = true;
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length > 0) upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
  }

  async function onRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const answer = (status: number, headers: Record<string, string> = {}): void => {
      res.writeHead(status, { 'Content-Length': '0', Connection: 'close', ...headers }).end();
    };
    const entry = authorize(req.headers['proxy-authorization']);
    if (entry === null) return answer(407, { 'Proxy-Authenticate': REALM });
    const target = parseAbsolute(req.url ?? '');
    if (target === null) return answer(400);
    const verdict = await judge(entry, target.authority, false);
    if ('refused' in verdict) return answer(verdict.refused);
    const { host, port } = target.authority;
    const upstreamRequest = http.request({
      method: req.method,
      path: target.path,
      // Host is the authority checked, never what the client wrote; one request per upstream connection.
      headers: [
        ...forwardable(req.rawHeaders, ['host']),
        ['Host', port === 80 ? host : `${host}:${port}`],
        ['Connection', 'close'],
      ].flat(),
      setHost: false,
      createConnection: () => open(entry, verdict.address, port, req.socket, false),
    });
    upstreamRequest.on('response', (upstream) => {
      const status = upstream.statusCode ?? 0;
      // writeHead throws on a status outside 100–599 or a header it can't send: the page gets 502, never a crash.
      try {
        if (status < 100 || status > 599) throw new RangeError('Bad status');
        res.writeHead(status, forwardable(upstream.rawHeaders).flat());
      } catch {
        upstream.destroy();
        if (!res.headersSent) answer(502);
        else res.destroy();
        return;
      }
      upstream.pipe(res);
    });
    upstreamRequest.on('error', () => {
      if (!res.headersSent) answer(502);
      else res.destroy();
    });
    req.pipe(upstreamRequest);
  }

  // The request-target names the authority, so a missing Host is no reason to refuse; the client's is never used.
  const server = http.createServer({
    maxHeaderSize: 16 * 1024,
    requestTimeout: 30_000,
    headersTimeout: 30_000,
    requireHostHeader: false,
  });
  server.on('request', (req, res) => void onRequest(req, res).catch(() => res.destroy()));
  server.on(
    'connect',
    (req, socket, head) => void onConnect(req, socket, head).catch(() => socket.destroy()),
  );
  // No absolute-form upgrade: Chromium sends WebSockets through CONNECT.
  server.on('upgrade', (_req, socket) => refuseRaw(socket, 400));
  server.on('clientError', (_error, socket) => {
    if (socket.writable) refuseRaw(socket, 400);
    else socket.destroy();
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const port = (server.address() as net.AddressInfo).port;

  function close(windowId: string): void {
    const entry = windows.get(windowId);
    if (!entry) return;
    windows.delete(windowId);
    if (byUser.get(entry.window.username) === entry) byUser.delete(entry.window.username);
    for (const socket of entry.upstream) socket.destroy();
    for (const client of entry.clients) client.destroy();
  }

  return {
    port,
    open(window) {
      close(window.id);
      const entry: Entry = {
        window: { ...window },
        digest: digestOf(window.password),
        loopback: originKeys(window.loopback),
        purpose: { applet: 'review', reason: 'browse', source: { kind: 'reviewWindow', id: window.id } },
        upstream: new Set(),
        waiting: 0,
        clients: new Set(),
      };
      windows.set(window.id, entry);
      byUser.set(window.username, entry);
    },
    update(windowId, loopback) {
      const entry = windows.get(windowId);
      if (entry) entry.loopback = originKeys(loopback);
    },
    close,
    async stop() {
      for (const id of [...windows.keys()]) close(id);
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    },
  };
}
