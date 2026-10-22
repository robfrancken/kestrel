import http from 'node:http';
import net from 'node:net';

import type { RouterPages } from '../src';

// Shared by the router's tests: localised page text, a site that records what reaches it, and a raw HTTP client that
// writes exactly the bytes a test gives it (Node's own client would fix up a request a browser page could still send).

export const PAGES: RouterPages = {
  unknown: { title: 'No site <here>', body: 'Nothing answers at this name.' },
  stopped: { title: 'The site is stopped', body: 'Start it to open it.', linkText: 'Open the site' },
  unreachable: {
    title: 'The site is not answering',
    body: 'It is starting or crashed.',
    linkText: 'Open the site',
  },
};

export interface Seen {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  rawHeaders: string[];
}

export interface Site {
  port: number;
  seen: Seen[];
  server: http.Server;
  close(): Promise<void>;
}

/** A site on 127.0.0.1: answers `ok <url>` unless `handle` answers, and records every request that reaches it. */
export async function startSite(
  handle?: (req: http.IncomingMessage, res: http.ServerResponse) => void,
): Promise<Site> {
  const seen: Seen[] = [];
  const server = http.createServer((req, res) => {
    seen.push({
      method: req.method ?? '',
      url: req.url ?? '',
      headers: req.headers,
      rawHeaders: req.rawHeaders,
    });
    if (handle) return handle(req, res);
    const body = `ok ${req.url ?? ''}`;
    res.writeHead(200, { 'Content-Type': 'text/plain', 'Content-Length': Buffer.byteLength(body) }).end(body);
  });
  // Upgraded sockets leave the server's own tracking, so close() ends them itself.
  const sockets = new Set<net.Socket>();
  server.on('connection', (socket: net.Socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: (server.address() as net.AddressInfo).port,
    seen,
    server,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        for (const socket of sockets) socket.destroy();
      }),
  };
}

export interface RawResponse {
  status: number;
  /** Lowercased names, every value. */
  headers: Map<string, string[]>;
  body: string;
}

export function parseResponse(text: string): RawResponse {
  const end = text.indexOf('\r\n\r\n');
  const [statusLine = '', ...lines] = text.slice(0, end === -1 ? text.length : end).split('\r\n');
  const headers = new Map<string, string[]>();
  for (const line of lines) {
    const colon = line.indexOf(':');
    const name = line.slice(0, colon).toLowerCase();
    headers.set(name, [...(headers.get(name) ?? []), line.slice(colon + 1).trim()]);
  }
  return { status: Number(statusLine.split(' ')[1]), headers, body: end === -1 ? '' : text.slice(end + 4) };
}

/** Writes `request` as is and reads until the server closes the connection. */
export function send(port: number, request: string | Buffer, host = '127.0.0.1'): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port }, () => socket.write(request));
    const chunks: Buffer[] = [];
    socket.on('data', (chunk: Buffer) => chunks.push(chunk));
    socket.on('close', () => resolve(Buffer.concat(chunks).toString('latin1')));
    socket.on('error', reject);
  });
}

/** A request with `Connection: close`, so the answer ends with the connection. */
export const request = (
  target: string,
  host: string | null,
  headers: string[] = [],
  method = 'GET',
): string =>
  [
    `${method} ${target} HTTP/1.1`,
    ...(host === null ? [] : [`Host: ${host}`]),
    'Connection: close',
    ...headers,
    '',
    '',
  ].join('\r\n');

export const once = <T>(emitter: NodeJS.EventEmitter, event: string): Promise<T> =>
  new Promise((resolve) => emitter.once(event, resolve));

/** Opens a connection and reads until the head of the answer has arrived. */
export function openUpgrade(
  port: number,
  head: string | Buffer,
): Promise<{ socket: net.Socket; response: RawResponse; rest: Buffer }> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: '127.0.0.1', port }, () => socket.write(head));
    let received = Buffer.alloc(0);
    const onData = (chunk: Buffer) => {
      received = Buffer.concat([received, chunk]);
      const end = received.indexOf('\r\n\r\n');
      if (end === -1) return;
      socket.off('data', onData);
      resolve({
        socket,
        response: parseResponse(received.subarray(0, end + 4).toString('latin1')),
        rest: received.subarray(end + 4),
      });
    };
    socket.on('data', onData);
    socket.on('error', reject);
  });
}

/** Reads from `socket` until `expected` bytes have arrived. */
export function readExactly(
  socket: net.Socket,
  expected: string,
  already: Buffer = Buffer.alloc(0),
): Promise<string> {
  return new Promise((resolve) => {
    let received = already;
    const check = () => {
      if (received.length < expected.length) return;
      socket.off('data', onData);
      resolve(received.toString('latin1'));
    };
    const onData = (chunk: Buffer) => {
      received = Buffer.concat([received, chunk]);
      check();
    };
    socket.on('data', onData);
    check();
  });
}

/** A free loopback port: listened on, then closed again. */
export async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as net.AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

/** Whether this system can bind [::1]. */
export async function hasIpv6Loopback(): Promise<boolean> {
  const server = net.createServer();
  const bound = await new Promise<boolean>((resolve) => {
    server.once('error', () => resolve(false));
    server.listen(0, '::1', () => resolve(true));
  });
  if (bound) await new Promise<void>((resolve) => server.close(() => resolve()));
  return bound;
}
