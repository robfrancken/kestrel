import net from 'node:net';

import { normalizeHost } from './rules';

// Loopback (suite principles §3.2) is always allowed and never listed. It's decided from the host as written, never
// by resolving it: `localhost`, 127.0.0.0/8, ::1 and their IPv4-mapped forms.

const LOOPBACK = new net.BlockList();
LOOPBACK.addSubnet('127.0.0.0', 8, 'ipv4');
LOOPBACK.addAddress('::1', 'ipv6');

export function isLoopback(host: string): boolean {
  const name = normalizeHost(host);
  if (name === 'localhost') return true;
  const family = net.isIP(name);
  if (family === 0) return false;
  return LOOPBACK.check(name, family === 4 ? 'ipv4' : 'ipv6');
}

export interface LoopbackListener {
  port: number;
  /** The bound address while listening: always 127.0.0.1. */
  address(): { address: string; port: number } | null;
  /** Stops accepting. Sockets already accepted stay open: their owner closes them. */
  close(): Promise<void>;
}

/** A TCP server on 127.0.0.1 only (`port` 0 picks a free one): an SSH tunnel's local end, a capture listener. */
export function listenLoopback(onSocket: (socket: net.Socket) => void, port = 0): Promise<LoopbackListener> {
  const server = net.createServer(onSocket);
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      const bound = server.address() as net.AddressInfo;
      resolve({
        port: bound.port,
        address() {
          const current = server.address() as net.AddressInfo | null;
          return current === null ? null : { address: current.address, port: current.port };
        },
        close: () =>
          new Promise<void>((done) => {
            if (!server.listening) return done();
            server.close(() => done());
          }),
      });
    });
  });
}
