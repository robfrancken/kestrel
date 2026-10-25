import type { AddressInfo } from 'node:net';
import tls from 'node:tls';

// For tests (sites Phase 3 plan §3.2.3): whether a TLS client that trusts only `ca` accepts `chain` (leaf first, with
// its `key`) for `servername`, decided by a real handshake on loopback. The core's CA tests use it to prove its name
// constraints hold: a leaf for a real domain must fail even when the right intermediate signed it.

const HANDSHAKE_MS = 2_000;

export async function verifyChain(options: {
  ca: string;
  chain: string[];
  key: string;
  servername: string;
}): Promise<boolean> {
  const server = tls.createServer({ cert: options.chain.join('\n'), key: options.key });
  server.on('tlsClientError', () => undefined);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    return await new Promise<boolean>((resolve) => {
      const socket = tls.connect({
        host: '127.0.0.1',
        port,
        servername: options.servername,
        ca: [options.ca],
      });
      const done = (trusted: boolean) => {
        clearTimeout(timer);
        socket.destroy();
        resolve(trusted);
      };
      const timer = setTimeout(() => done(false), HANDSHAKE_MS);
      socket.once('secureConnect', () => done(socket.authorized));
      socket.once('error', () => done(false));
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}
