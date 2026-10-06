import type net from 'node:net';

import { ftError } from '@suite/contracts';

import { MAX_HOPS } from '../config/resolve';
import type { SshEvent, SshTunnel, SshTunnelOptions } from '../types';
import { connectChain, forwardOut, type Chain } from './chain';
import { LocalServer } from './local-server';

type State = 'connecting' | 'ready' | 'reconnecting' | 'closed';

const describeTarget = (target: SshTunnelOptions['target']) => `${target.host}:${target.port}`;

export class Tunnel implements SshTunnel {
  readonly localHost = '127.0.0.1' as const;
  localPort = 0;
  private current: State = 'connecting';
  private chain: Chain | null = null;
  private readonly server: LocalServer;
  /** Aborts connecting when the tunnel closes or the caller's signal fires. */
  private readonly connecting = new AbortController();
  private readonly onAbort = () => void this.close();

  constructor(private readonly options: SshTunnelOptions) {
    this.server = new LocalServer((socket) => this.forward(socket));
  }

  state(): 'ready' | 'reconnecting' | 'closed' {
    return this.current === 'connecting' ? 'reconnecting' : this.current;
  }

  private emit(event: SshEvent): void {
    try {
      this.options.onEvent?.(event);
    } catch {
      // A listener's failure must not break the tunnel.
    }
  }

  private debug(message: string): void {
    this.emit({ type: 'debug', message });
  }

  async start(): Promise<void> {
    this.options.signal?.addEventListener('abort', this.onAbort);
    try {
      this.chain = await this.connect();
      this.localPort = await this.server.listen(0);
    } catch (error) {
      await this.close(false);
      throw this.current === 'closed' && this.options.signal?.aborted
        ? ftError('CANCELLED', 'The SSH connection was cancelled')
        : error;
    }
    this.current = 'ready';
    this.emit({ type: 'ready', localPort: this.localPort });
  }

  /** Connects the chain and checks that the last hop can reach the target. */
  private async connect(): Promise<Chain> {
    const chain = await connectChain({
      options: this.options,
      emit: (event) => this.emit(event),
      debug: (message) => this.debug(message),
      signal: this.connecting.signal,
    });
    try {
      const probe = await forwardOut(chain.last, this.options.target.host, this.options.target.port);
      probe.destroy();
    } catch (error) {
      chain.end();
      throw ftError(
        'SSH_TUNNEL_FAILED',
        `The last SSH hop could not forward to ${describeTarget(this.options.target)}: ${(error as Error).message}`,
        { retryable: true },
      );
    }
    return chain;
  }

  private forward(socket: net.Socket): void {
    const chain = this.chain;
    if (this.current !== 'ready' || chain === null) {
      socket.destroy();
      return;
    }
    const { host, port } = this.options.target;
    forwardOut(chain.last, host, port).then(
      (channel) => {
        if (socket.destroyed) {
          channel.destroy();
          return;
        }
        socket.on('error', () => channel.destroy());
        channel.on('error', () => socket.destroy());
        socket.once('close', () => channel.destroy());
        channel.once('close', () => socket.destroy());
        socket.pipe(channel).pipe(socket);
      },
      (error: Error) => {
        this.debug(`forwarding to ${describeTarget(this.options.target)} failed: ${error.message}`);
        socket.destroy();
      },
    );
  }

  async close(emit = true): Promise<void> {
    if (this.current === 'closed') return;
    this.current = 'closed';
    this.options.signal?.removeEventListener('abort', this.onAbort);
    this.connecting.abort();
    await this.server.close();
    this.chain?.end();
    this.chain = null;
    if (emit) this.emit({ type: 'closed' });
  }
}

export async function openTunnel(options: SshTunnelOptions): Promise<SshTunnel> {
  if (!Array.isArray(options.hops) || options.hops.length === 0 || options.hops.length > MAX_HOPS) {
    throw ftError('SSH_CONFIG_ERROR', `An SSH tunnel needs 1–${MAX_HOPS} hops`);
  }
  if (options.signal?.aborted) throw ftError('CANCELLED', 'The SSH connection was cancelled');
  const tunnel = new Tunnel(options);
  await tunnel.start();
  return tunnel;
}
