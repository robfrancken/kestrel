import { createHmac } from 'node:crypto';
import net from 'node:net';
import path from 'node:path';

import { suiteError } from '@suite/contracts';

// WP 5.18 (plan §1.2 item 3, WP 4.1 plan §2.4): the MCP bridge's local socket. A Unix domain socket (macOS, Linux) or
// a named pipe (Windows) never leaves the computer, so it needs no egress rule and is never listed. Both ends refuse
// anything else before they listen or connect: a host and port, a relative path, an abstract socket name.

/** `\\.\pipe\<name>`, one segment, the only form Windows uses for a local pipe. */
const PIPE = /^\\\\\.\\pipe\\[^\\/:*?"<>|\0]{1,200}$/;

/** Whether `endpoint` names a local socket on `platform`: a pipe name on Windows, an absolute file path elsewhere. */
export function isLocalSocketEndpoint(
  endpoint: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (platform === 'win32') return PIPE.test(endpoint);
  return endpoint.startsWith('/') && !endpoint.includes('\0') && path.posix.isAbsolute(endpoint);
}

const notLocal = () =>
  suiteError('INVALID_INPUT', 'Only a local socket or named pipe can be used here', {
    data: { reason: 'notLocalSocket' },
  });

export interface LocalSocketListener {
  endpoint: string;
  /** Stops accepting. Sockets already accepted stay open: their owner closes them. */
  close(): Promise<void>;
}

/** A server on a local socket or named pipe only; the caller owns the path's folder and its permissions. */
export function listenLocalSocket(
  endpoint: string,
  onSocket: (socket: net.Socket) => void,
): Promise<LocalSocketListener> {
  if (!isLocalSocketEndpoint(endpoint)) return Promise.reject(notLocal());
  const server = net.createServer(onSocket);
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen({ path: endpoint, exclusive: true }, () => {
      server.off('error', reject);
      resolve({
        endpoint,
        close: () =>
          new Promise<void>((done) => {
            if (!server.listening) return done();
            server.close(() => done());
          }),
      });
    });
  });
}

/** A connection to a local socket or named pipe only; rejects with Node's error (ENOENT, ECONNREFUSED) when none. */
export function connectLocalSocket(endpoint: string): Promise<net.Socket> {
  if (!isLocalSocketEndpoint(endpoint)) return Promise.reject(notLocal());
  return new Promise((resolve, reject) => {
    const socket = net.connect({ path: endpoint });
    socket.once('error', reject);
    socket.once('connect', () => {
      socket.off('error', reject);
      resolve(socket);
    });
  });
}

/**
 * The MCP bridge's proof (WP 5.18 plan §3.1.2), one copy for both ends: the core and `suite-mcp` each prove they hold
 * the token without sending it. HMAC-SHA256 keyed with the token's 32 bytes, over the ASCII label, then the client's
 * nonce, then the server's (32 bytes each), as base64url. The labels stop one side's proof passing as the other's.
 */
export function bridgeProof(
  token: string,
  label: 'server' | 'client',
  clientNonce: string,
  serverNonce: string,
): string {
  return createHmac('sha256', Buffer.from(token, 'base64url'))
    .update(label)
    .update(Buffer.from(clientNonce, 'base64url'))
    .update(Buffer.from(serverNonce, 'base64url'))
    .digest('base64url');
}
