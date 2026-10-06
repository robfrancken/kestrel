import type net from 'node:net';

import { ftError, type FtError } from '@suite/contracts';

import { MAX_HOPS } from '../config/resolve';
import { Redactor } from '../redact';
import type { SshEvent, SshTunnel, SshTunnelOptions } from '../types';
import { connectChain, forwardOut, type Chain } from './chain';
import { LocalServer } from './local-server';
import { retryWithBackoff } from './reconnect';

type State = 'connecting' | 'ready' | 'reconnecting' | 'closed';

const describeTarget = (target: SshTunnelOptions['target']) => `${target.host}:${target.port}`;
const cancelled = () => ftError('CANCELLED', 'The SSH connection was cancelled');

/** A socket accepted while the chain is down: it waits (up to the ready timeout) for the chain to come back. */
interface Waiting {
  socket: net.Socket;
  timer: NodeJS.Timeout;
}

export class Tunnel implements SshTunnel {
  readonly localHost = '127.0.0.1' as const;
  localPort = 0;
  private current: State = 'connecting';
  private chain: Chain | null = null;
  private readonly server: LocalServer;
  private readonly waiting = new Set<Waiting>();
  /** Aborts the connect or reconnect in progress when the tunnel closes. */
  private attempt = new AbortController();
  private readonly redactor = new Redactor();
  /** The caller's options, with secrets recorded for redaction as they are handed out. */
  private readonly chainOptions: SshTunnelOptions;
  private readonly onAbort = () => void this.close();

  constructor(private readonly options: SshTunnelOptions) {
    this.server = new LocalServer((socket) => this.accept(socket));
    this.chainOptions = {
      ...options,
      getSecret: async (hop, kind) => {
        const secret = await options.getSecret(hop, kind);
        this.redactor.add(secret);
        return secret;
      },
      keyboardInteractive: async (hop, request) => {
        const answers = await options.keyboardInteractive(hop, request);
        for (const answer of answers ?? []) this.redactor.add(answer);
        return answers;
      },
    };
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
    this.emit({ type: 'debug', message: this.redactor.redact(message) });
  }

  async start(): Promise<void> {
    this.options.signal?.addEventListener('abort', this.onAbort);
    try {
      this.use(await this.connect());
      this.localPort = await this.server.listen(0);
    } catch (error) {
      const wasClosed = this.current === 'closed';
      await this.close(false);
      throw wasClosed ? cancelled() : error;
    }
    // A drop between connecting and listening has already started a reconnect.
    if (this.current === 'connecting') this.current = 'ready';
    this.emit({ type: 'ready', localPort: this.localPort });
  }

  /** Connects the chain and checks that the last hop can reach the target. */
  private async connect(): Promise<Chain> {
    const chain = await connectChain({
      options: this.chainOptions,
      emit: (event) => this.emit(event),
      debug: (message) => this.debug(message),
      redact: (text) => this.redactor.redact(text),
      signal: this.attempt.signal,
    });
    try {
      const probe = await forwardOut(chain.last, this.options.target.host, this.options.target.port);
      probe.destroy();
    } catch (error) {
      chain.end(true);
      throw ftError(
        'SSH_TUNNEL_FAILED',
        `The last SSH hop could not forward to ${describeTarget(this.options.target)}: ${this.redactor.redact((error as Error).message)}`,
        { retryable: true },
      );
    }
    return chain;
  }

  private use(chain: Chain): void {
    this.chain = chain;
    chain.onDrop((error) => this.dropped(chain, error));
  }

  /** A hop went away: fail the sockets in flight, keep the local port, and reconnect in the background. */
  private dropped(chain: Chain, error: FtError): void {
    if (this.chain !== chain || this.current === 'closed') return;
    this.chain = null;
    chain.end(true);
    this.current = 'reconnecting';
    this.emit({ type: 'dropped', error });
    // Reset rather than end: a database client must see an error, not a clean end of stream.
    for (const socket of this.server.sockets) socket.resetAndDestroy();
    void this.reconnect();
  }

  private async reconnect(): Promise<void> {
    let chain: Chain;
    try {
      chain = await retryWithBackoff(() => this.connect(), {
        signal: this.attempt.signal,
        onRetry: (attempt, delayMs) => this.emit({ type: 'reconnecting', attempt, delayMs }),
      });
    } catch (error) {
      if (this.current === 'closed') return;
      // Not worth retrying (authentication, host key, configuration): give up and close.
      this.debug(`reconnecting gave up: ${(error as Error).message}`);
      await this.close();
      return;
    }
    if (this.current === 'closed') {
      chain.end();
      return;
    }
    this.use(chain);
    this.current = 'ready';
    this.emit({ type: 'reconnected' });
    for (const entry of [...this.waiting]) {
      this.waiting.delete(entry);
      clearTimeout(entry.timer);
      if (!entry.socket.destroyed) this.forward(entry.socket);
    }
  }

  private accept(socket: net.Socket): void {
    if (this.current === 'ready') {
      this.forward(socket);
      return;
    }
    if (this.current !== 'reconnecting') {
      socket.destroy();
      return;
    }
    const entry: Waiting = {
      socket,
      timer: setTimeout(() => {
        this.waiting.delete(entry);
        this.debug('a new connection gave up waiting for the SSH tunnel to reconnect');
        socket.resetAndDestroy();
      }, this.options.readyTimeoutMs),
    };
    this.waiting.add(entry);
    socket.once('close', () => {
      clearTimeout(entry.timer);
      this.waiting.delete(entry);
    });
  }

  private forward(socket: net.Socket): void {
    const chain = this.chain;
    if (chain === null) {
      socket.resetAndDestroy();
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
        channel.once('close', () => {
          if (!socket.destroyed) socket.end();
        });
        socket.pipe(channel).pipe(socket);
      },
      (error: Error) => {
        this.debug(`forwarding to ${describeTarget(this.options.target)} failed: ${error.message}`);
        socket.resetAndDestroy();
      },
    );
  }

  async close(emit = true): Promise<void> {
    if (this.current === 'closed') return;
    this.current = 'closed';
    this.options.signal?.removeEventListener('abort', this.onAbort);
    this.attempt.abort();
    for (const entry of this.waiting) clearTimeout(entry.timer);
    this.waiting.clear();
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
  if (options.signal?.aborted) throw cancelled();
  const tunnel = new Tunnel(options);
  await tunnel.start();
  return tunnel;
}
