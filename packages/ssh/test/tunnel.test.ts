import net from 'node:net';

import { suiteError, type SuiteError } from '@suite/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { SshEvent, SshTunnelOptions } from '../src/types';

// Tunnel state handling with the SSH chain replaced by fakes; the Docker tests cover the real chain.

interface FakeChain {
  end: ReturnType<typeof vi.fn>;
  last: object;
  clients: never[];
  onDrop: (handler: (error: SuiteError) => void) => void;
  drop: (error?: SuiteError) => void;
}

function fakeChain(droppedAlready = false): FakeChain {
  let handler: ((error: SuiteError) => void) | null = null;
  const lost: SuiteError = { code: 'CONNECTION_LOST', message: 'gone', retryable: true };
  return {
    end: vi.fn(),
    last: {},
    clients: [],
    onDrop: (h) => {
      handler = h;
      if (droppedAlready) h(lost);
    },
    drop: (error = lost) => handler?.(error),
  };
}

const connectChain = vi.fn<() => Promise<FakeChain>>();
vi.mock('../src/tunnel/chain', () => ({
  connectChain: () => connectChain(),
  forwardOut: () => Promise.resolve({ destroy: () => undefined }),
}));

const { openTunnel } = await import('../src/tunnel/tunnel');

function options(events: SshEvent[]): SshTunnelOptions {
  return {
    hops: [{ host: 'h', port: 22, user: 'u', auth: 'password', keyFiles: [], agent: null }],
    target: { host: 'db', port: 5432 },
    keepaliveIntervalMs: 15_000,
    keepaliveCountMax: 3,
    readyTimeoutMs: 60_000,
    verifyHostKey: () => Promise.resolve('accept'),
    keyboardInteractive: () => Promise.resolve(null),
    getSecret: () => Promise.resolve(null),
    // The chain is a fake here: it never opens a socket.
    openSocket: () => Promise.reject(new Error('not used')),
    onEvent: (event) => events.push(event),
  };
}

const types = (events: SshEvent[]) => events.filter((e) => e.type !== 'debug').map((e) => e.type);

describe('Tunnel reconnect states', () => {
  beforeEach(() => {
    connectChain.mockReset();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('stays reconnecting when the new chain drops before it is used', async () => {
    const first = fakeChain();
    const flaky = fakeChain(true);
    const good = fakeChain();
    connectChain.mockResolvedValueOnce(first).mockResolvedValueOnce(flaky).mockResolvedValueOnce(good);
    const events: SshEvent[] = [];
    const tunnel = await openTunnel(options(events));

    first.drop();
    await vi.advanceTimersByTimeAsync(1_000); // attempt 1: connects `flaky`, which is already gone
    expect(tunnel.state()).toBe('reconnecting');
    expect(types(events)).not.toContain('reconnected');

    await vi.advanceTimersByTimeAsync(1_000); // the second reconnect: `good`
    expect(tunnel.state()).toBe('ready');
    expect(types(events).filter((type) => type === 'reconnected')).toHaveLength(1);
    await tunnel.close();
  });

  it('reports why it gave up before closing', async () => {
    const first = fakeChain();
    connectChain
      .mockResolvedValueOnce(first)
      .mockRejectedValueOnce(suiteError('SSH_AUTH_FAILED', 'Tried: password'));
    const events: SshEvent[] = [];
    const tunnel = await openTunnel(options(events));

    first.drop();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(tunnel.state()).toBe('closed');
    const relevant = events.filter((e) => e.type === 'dropped' || e.type === 'closed');
    expect(relevant.map((e) => e.type)).toEqual(['dropped', 'dropped', 'closed']);
    expect(relevant[1]).toMatchObject({ error: { code: 'SSH_AUTH_FAILED' } });
  });
});

describe('LocalServer', () => {
  it('survives a client that resets its connection before it is forwarded', async () => {
    const { LocalServer } = await import('../src/tunnel/local-server');
    const accepted = new Promise<net.Socket>((resolve) => {
      const server = new LocalServer(resolve);
      void server.listen(0).then((port) => {
        const client = net.connect(port, '127.0.0.1', () => {
          client.write('x');
          client.resetAndDestroy();
        });
        client.on('error', () => undefined);
      });
      after.push(() => server.close());
    });
    const socket = await accepted;
    await new Promise<void>((resolve) => socket.once('close', () => resolve()));
    expect(socket.destroyed).toBe(true);
  });
});

const after: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(after.splice(0).map((close) => close()));
});
