import { EventEmitter } from 'node:events';
import { PassThrough, type Duplex } from 'node:stream';

import { suiteError } from '@suite/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ResolvedSshHop, SshTunnelOptions } from '../src/types';

// The hop chain with ssh2's Client replaced by a fake (suite principles §3.2): hop 1's socket comes from the caller's
// openSocket (the core's egress gate), later hops ride forwardOut channels, so the chain opens no socket itself.

class FakeClient extends EventEmitter {
  static made: FakeClient[] = [];
  config: Record<string, unknown> | null = null;
  readonly channels: PassThrough[] = [];

  constructor() {
    super();
    FakeClient.made.push(this);
  }

  connect(config: Record<string, unknown>): void {
    this.config = config;
    queueMicrotask(() => this.emit('ready'));
  }

  forwardOut(
    _from: string,
    _port: number,
    _host: string,
    _to: number,
    done: (e: Error | undefined, c: unknown) => void,
  ) {
    const channel = new PassThrough();
    this.channels.push(channel);
    done(undefined, channel);
  }

  end(): void {
    this.emit('close');
  }

  destroy(): void {
    this.emit('close');
  }
}

vi.mock('ssh2', () => ({ Client: FakeClient }));

const { connectChain } = await import('../src/tunnel/chain');

const hop = (host: string, port = 22): ResolvedSshHop => ({
  host,
  port,
  user: 'deploy',
  auth: 'agent',
  keyFiles: [],
  agent: null,
});

function context(
  openSocket: SshTunnelOptions['openSocket'],
  overrides: { readyTimeoutMs?: number; signal?: AbortSignal } = {},
) {
  return {
    options: {
      hops: [hop('bastion.example.com', 2222), hop('inner')],
      keepaliveIntervalMs: 15_000,
      keepaliveCountMax: 3,
      readyTimeoutMs: overrides.readyTimeoutMs ?? 60_000,
      verifyHostKey: () => Promise.resolve('accept' as const),
      keyboardInteractive: () => Promise.resolve(null),
      getSecret: () => Promise.resolve(null),
      openSocket,
    },
    emit: () => undefined,
    debug: () => undefined,
    redact: (text: string) => text.replaceAll('hunter2', '[redacted]'),
    signal: overrides.signal ?? new AbortController().signal,
  };
}

const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => {
      throw new Error('expected a failure');
    },
    (error: unknown) =>
      error as { code: string; message: string; retryable: boolean; data?: Record<string, unknown> },
  );

beforeEach(() => {
  FakeClient.made = [];
});

describe('connectChain and openSocket', () => {
  it('connects hop 1 over the socket openSocket made for its resolved host and port', async () => {
    const socket = new PassThrough() as Duplex;
    const openSocket = vi.fn<SshTunnelOptions['openSocket']>(() => Promise.resolve(socket));
    const chain = await connectChain(context(openSocket));
    expect(openSocket).toHaveBeenCalledTimes(1);
    expect(openSocket).toHaveBeenCalledWith(
      { host: 'bastion.example.com', port: 2222 },
      expect.any(AbortSignal),
    );
    const [first, second] = FakeClient.made;
    expect(first?.config).toMatchObject({ sock: socket, username: 'deploy' });
    expect(first?.config).not.toHaveProperty('host');
    expect(first?.config).not.toHaveProperty('port');
    // Hop 2 rides a channel through hop 1: no second socket.
    expect(second?.config).toMatchObject({ sock: first?.channels[0] });
    chain.end();
  });

  it('reports a refusal as SSH_CONNECT_FAILED naming the hop, keeping the cause, without retrying', async () => {
    const denied = suiteError('EGRESS_DENIED', 'blocked a connection to bastion.example.com:2222', {
      data: { host: 'bastion.example.com', port: 2222, applet: 'database', reason: 'ssh' },
    });
    const error = await failure(connectChain(context(() => Promise.reject(denied))));
    expect(error).toMatchObject({
      code: 'SSH_CONNECT_FAILED',
      retryable: false,
      data: { hop: 0, cause: 'EGRESS_DENIED', host: 'bastion.example.com', port: 2222 },
    });
    expect(error.message).toBe(
      'Could not connect to hop 1 (deploy@bastion.example.com:2222): blocked a connection to bastion.example.com:2222',
    );
    expect(FakeClient.made).toEqual([]);
  });

  it('reports a network error as a retryable SSH_CONNECT_FAILED, redacted', async () => {
    const refused = Object.assign(new Error('connect ECONNREFUSED hunter2'), { code: 'ECONNREFUSED' });
    const error = await failure(connectChain(context(() => Promise.reject(refused))));
    expect(error).toMatchObject({
      code: 'SSH_CONNECT_FAILED',
      retryable: true,
      data: { hop: 0, host: 'bastion.example.com', port: 2222 },
    });
    expect(error.message).toBe(
      'Could not connect to hop 1 (deploy@bastion.example.com:2222): connect ECONNREFUSED [redacted]',
    );
  });

  it('gives up on a socket that does not connect within the ready timeout', async () => {
    let seen: AbortSignal | null = null;
    const openSocket = (_target: { host: string; port: number }, signal: AbortSignal) => {
      seen = signal;
      return new Promise<Duplex>((_resolve, reject) =>
        signal.addEventListener('abort', () => reject(suiteError('CANCELLED', 'cancelled'))),
      );
    };
    const error = await failure(connectChain(context(openSocket, { readyTimeoutMs: 50 })));
    expect(error).toMatchObject({
      code: 'SSH_CONNECT_FAILED',
      retryable: true,
      data: { hop: 0, host: 'bastion.example.com', port: 2222 },
    });
    expect(error.message).toBe('Timed out connecting to hop 1 (deploy@bastion.example.com:2222)');
    expect((seen as AbortSignal | null)?.aborted).toBe(true);
  });

  it('is cancelled through its signal while the socket connects', async () => {
    const controller = new AbortController();
    const openSocket = (_target: { host: string; port: number }, signal: AbortSignal) =>
      new Promise<Duplex>((_resolve, reject) =>
        signal.addEventListener('abort', () => reject(suiteError('CANCELLED', 'cancelled'))),
      );
    const pending = failure(connectChain(context(openSocket, { signal: controller.signal })));
    controller.abort();
    expect(await pending).toMatchObject({ code: 'CANCELLED' });
  });
});
