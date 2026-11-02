import type { Socket } from 'node:net';

import { suiteError, toSuiteError, type SuiteError } from '@suite/contracts';
import type { ConnectParams } from '@suite/driver-api';
import { isLoopback, listenLoopback } from '@suite/egress';

import type { Logger } from '#core/services';

// The relay (WP 5.1 §3.6): an external driver gets the network the core's own drivers get. It connects to a listener
// on 127.0.0.1, and each socket it opens there is piped to the core's gated socket for the configured host, so the
// egress gate decides and the ledger lists the traffic. `accepted()` lets the adapter check that the driver really
// connected through it (approval change 8). It contains an honest driver, not a dishonest one, which can open raw
// sockets (the trust model, §4.1).

export interface Relay {
  host: '127.0.0.1';
  port: number;
  /** The sockets the driver has opened through the relay. */
  accepted(): number;
  /** The last upstream failure, or null; once the gate has refused (EGRESS_DENIED), that refusal. */
  lastError(): SuiteError | null;
  /** Stops listening and ends every socket. */
  close(): Promise<void>;
}

/**
 * A relay to `params.host:params.port`, or null when the driver needs none: a Unix socket, no host (a file), or a
 * loopback host, an SSH tunnel's local end included, which the gate exempts anyway. A remote host without the gate's
 * socket factory fails closed (INTERNAL). At most `maxSockets` sockets are open at once; one more is closed.
 */
export async function openRelay(
  params: Pick<ConnectParams, 'host' | 'port' | 'socketPath' | 'socketFactory'>,
  opts: { maxSockets: number; logger: Logger },
): Promise<Relay | null> {
  const { host, port, socketFactory } = params;
  if (params.socketPath !== null || host === null || isLoopback(host)) return null;
  if (!socketFactory) throw suiteError('INTERNAL', 'No egress gate for this connection');
  if (port === null) throw suiteError('INTERNAL', 'No port for this connection');

  /** Every socket, both ends, for close(). */
  const open = new Set<Socket>();
  /** The driver's sockets open now, for the limit. */
  let live = 0;
  let accepted = 0;
  let lastError: SuiteError | null = null;
  let closing = false;

  const listener = await listenLoopback((downstream) => {
    if (closing || live >= opts.maxSockets) {
      downstream.destroy();
      return;
    }
    accepted += 1;
    live += 1;
    const upstream = socketFactory();
    open.add(downstream);
    open.add(upstream);
    downstream.on('close', () => {
      live -= 1;
      open.delete(downstream);
      upstream.destroy();
    });
    upstream.on('close', () => {
      open.delete(upstream);
      downstream.destroy();
    });
    downstream.on('error', () => upstream.destroy());
    upstream.on('error', (error) => {
      const failure = toSuiteError(error, 'The connection to the database failed');
      // A refusal by the gate is what the user must see, so a later failure never hides it.
      if (lastError?.code !== 'EGRESS_DENIED') lastError = failure;
      opts.logger.warn('An external driver relay socket failed', { code: failure.code });
      downstream.destroy();
    });
    downstream.pipe(upstream);
    upstream.pipe(downstream);
    upstream.connect(port, host);
  });

  return {
    host: '127.0.0.1',
    port: listener.port,
    accepted: () => accepted,
    lastError: () => lastError,
    async close() {
      closing = true;
      for (const socket of open) socket.destroy();
      open.clear();
      await listener.close();
    },
  };
}
