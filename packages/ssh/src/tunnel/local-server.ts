import type net from 'node:net';

import { listenLoopback, type LoopbackListener } from '@suite/egress';

/** The tunnel's local end: a TCP server on 127.0.0.1 whose sockets the tunnel forwards through the last hop. */
export class LocalServer {
  readonly sockets = new Set<net.Socket>();
  private listener: LoopbackListener | null = null;

  constructor(private readonly onSocket: (socket: net.Socket) => void) {}

  /** Listens on 127.0.0.1 (through the egress package's listenLoopback) and resolves with the port (`port` 0 picks a free one). */
  async listen(port = 0): Promise<number> {
    this.listener = await listenLoopback((socket) => {
      this.sockets.add(socket);
      socket.once('close', () => this.sockets.delete(socket));
      // A client that resets its connection must never become an uncaught exception in the core.
      socket.on('error', () => socket.destroy());
      this.onSocket(socket);
    }, port);
    return this.listener.port;
  }

  /** Stops accepting and destroys every open socket. */
  async close(): Promise<void> {
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
    await this.listener?.close();
  }
}
