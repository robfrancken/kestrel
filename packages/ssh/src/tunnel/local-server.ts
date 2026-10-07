import net from 'node:net';

/** The tunnel's local end: a TCP server on 127.0.0.1 whose sockets the tunnel forwards through the last hop. */
export class LocalServer {
  readonly sockets = new Set<net.Socket>();
  private readonly server: net.Server;

  constructor(onSocket: (socket: net.Socket) => void) {
    this.server = net.createServer((socket) => {
      this.sockets.add(socket);
      socket.once('close', () => this.sockets.delete(socket));
      // A client that resets its connection must never become an uncaught exception in the core.
      socket.on('error', () => socket.destroy());
      onSocket(socket);
    });
  }

  /** Listens on 127.0.0.1 and resolves with the port (`port` 0 picks a free one). */
  listen(port = 0): Promise<number> {
    return new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(port, '127.0.0.1', () => {
        this.server.off('error', reject);
        resolve((this.server.address() as net.AddressInfo).port);
      });
    });
  }

  /** Stops accepting and destroys every open socket. */
  close(): Promise<void> {
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
    return new Promise((resolve) => {
      if (!this.server.listening) return resolve();
      this.server.close(() => resolve());
    });
  }
}
