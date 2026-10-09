import net from 'node:net';

/**
 * A TCP relay in front of a bastion, so a test can cut or stall only its own SSH connection. Restarting the shared
 * bastion container would also cut every other worktree's tests.
 */
export class TcpProxy {
  private readonly server: net.Server;
  private readonly pairs = new Set<[net.Socket, net.Socket]>();
  private refusing = false;
  private stalled = false;
  port = 0;

  constructor(
    private readonly targetHost: string,
    private readonly targetPort: number,
  ) {
    this.server = net.createServer((client) => this.accept(client));
  }

  private accept(client: net.Socket): void {
    if (this.refusing) {
      client.resetAndDestroy();
      return;
    }
    const upstream = net.connect(this.targetPort, this.targetHost);
    const pair: [net.Socket, net.Socket] = [client, upstream];
    this.pairs.add(pair);
    const forget = () => {
      this.pairs.delete(pair);
      client.destroy();
      upstream.destroy();
    };
    for (const [from, to] of [
      [client, upstream],
      [upstream, client],
    ] as const) {
      from.on('data', (chunk: Buffer) => {
        // A stalled link swallows traffic in both directions, like a dead route: no FIN, no RST.
        if (!this.stalled) to.write(chunk);
      });
      from.on('error', forget);
      from.on('close', forget);
    }
  }

  listen(): Promise<number> {
    return new Promise((resolve) => {
      this.server.listen(0, '127.0.0.1', () => {
        this.port = (this.server.address() as net.AddressInfo).port;
        resolve(this.port);
      });
    });
  }

  /** Resets every relayed connection, as if the bastion dropped them. */
  cut(): void {
    for (const [client, upstream] of this.pairs) {
      client.resetAndDestroy();
      upstream.destroy();
    }
    this.pairs.clear();
  }

  /** While true, new connections are reset at once (the bastion is unreachable). */
  refuse(on: boolean): void {
    this.refusing = on;
  }

  /** While true, traffic is silently dropped, so only keepalive can notice. */
  stall(on: boolean): void {
    this.stalled = on;
  }

  get connections(): number {
    return this.pairs.size;
  }

  close(): Promise<void> {
    this.cut();
    return new Promise((resolve) => this.server.close(() => resolve()));
  }
}
