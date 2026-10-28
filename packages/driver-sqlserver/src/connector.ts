import type { Socket } from 'node:net';

// tedious's `connector` (WP 5.3 plan §2.3): every socket comes from the core's egress gate, including the one for an
// Azure SQL redirect, whose host the gate refuses unless the connection allows it. tedious calls it with the host and
// port to reach, its DNS lookup (unused: the gate resolves) and its connect signal.

export type Connector = (
  target: { host: string; port: number },
  lookup: unknown,
  signal: AbortSignal,
) => Promise<Socket>;

/** Why the connect stopped: tedious checks its own signal after a rejection, so this only has to be an Error. */
const aborted = (signal: AbortSignal): Error =>
  signal.reason instanceof Error ? signal.reason : new Error('The connect was aborted');

export function makeConnector(socketFactory: () => Socket): Connector {
  return (target, _lookup, signal) =>
    new Promise((resolve, reject) => {
      if (signal.aborted) return reject(aborted(signal));
      const socket = socketFactory();
      const settle = () => {
        signal.removeEventListener('abort', onAbort);
        socket.removeListener('connect', onConnect);
        socket.removeListener('error', onError);
      };
      const onConnect = () => {
        settle();
        resolve(socket);
      };
      const onError = (error: Error) => {
        settle();
        socket.destroy();
        reject(error);
      };
      const onAbort = () => {
        settle();
        socket.destroy();
        reject(aborted(signal));
      };
      socket.once('connect', onConnect);
      socket.once('error', onError);
      signal.addEventListener('abort', onAbort, { once: true });
      socket.connect(target.port, target.host);
    });
}
