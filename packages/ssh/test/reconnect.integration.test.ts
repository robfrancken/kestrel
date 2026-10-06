import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { openTunnel, type SshTunnel } from '../src';
import { BASTION_A, bastionA, credentials } from './helpers/env';
import { TcpProxy } from './helpers/proxy';
import { PG14, pgQuery, tunnelOptions } from './helpers/tunnel';

// Keepalive and reconnect (acceptance criterion 5). The tunnel reaches bastion-a through a local TCP proxy, and the
// test drops or stalls that proxy's connections: the same effect on the tunnel as killing the bastion's connection,
// without restarting the bastion that every other test (and worktree) shares.

const proxy = new TcpProxy(BASTION_A.host, BASTION_A.port);
const tunnels: SshTunnel[] = [];

beforeAll(async () => {
  await proxy.listen();
});
afterAll(async () => {
  await Promise.all(tunnels.map((tunnel) => tunnel.close()));
  await proxy.close();
});

async function proxiedTunnel(keepalive = { keepaliveIntervalMs: 1_000, keepaliveCountMax: 2 }) {
  const options = tunnelOptions([bastionA({ host: '127.0.0.1', port: proxy.port })], PG14, keepalive);
  const tunnel = await openTunnel(options);
  tunnels.push(tunnel);
  return { tunnel, options };
}

const types = (options: ReturnType<typeof tunnelOptions>) =>
  options.events.filter((event) => event.type !== 'debug').map((event) => event.type);

describe('a dropped bastion connection', () => {
  it('emits dropped, reconnects on the same local port and fails in-flight sockets cleanly', async () => {
    const { tunnel, options } = await proxiedTunnel();
    const port = tunnel.localPort;

    const session = new pg.Client({
      host: '127.0.0.1',
      port,
      user: 'postgres',
      password: credentials.pgPassword,
      database: 'postgres',
    });
    await session.connect();
    const sessionError = new Promise<Error>((resolve) => session.on('error', resolve));
    // A query in flight when the link drops.
    const inFlight = session.query('select pg_sleep(5)').then(
      () => null,
      (error: unknown) => error as Error,
    );

    proxy.cut();

    // The in-flight query fails within a few seconds instead of hanging.
    const failure = await Promise.race([
      inFlight,
      new Promise<'hung'>((resolve) => setTimeout(() => resolve('hung'), 4_000)),
    ]);
    expect(failure).toBeInstanceOf(Error);
    await expect(sessionError).resolves.toBeInstanceOf(Error);

    await expect.poll(() => tunnel.state(), { timeout: 15_000 }).toBe('ready');
    expect(tunnel.localPort).toBe(port);
    expect(types(options)).toEqual([
      'hopConnecting',
      'hopConnected',
      'ready',
      'dropped',
      'reconnecting',
      'hopConnecting',
      'hopConnected',
      'reconnected',
    ]);
    const dropped = options.events.find((event) => event.type === 'dropped');
    expect(dropped).toMatchObject({ error: { code: 'CONNECTION_LOST' } });
    const reconnecting = options.events.find((event) => event.type === 'reconnecting');
    expect(reconnecting).toMatchObject({ attempt: 1 });

    await expect(pgQuery(port, 'select 2 as two')).resolves.toEqual([{ two: 2 }]);
    await tunnel.close();
  });

  it('holds new sockets while reconnecting and serves them once the chain is back', async () => {
    const { tunnel, options } = await proxiedTunnel();
    const port = tunnel.localPort;

    proxy.refuse(true);
    proxy.cut();
    await expect.poll(() => tunnel.state(), { timeout: 5_000 }).toBe('reconnecting');

    const waiting = pgQuery<{ three: number }>(port, 'select 3 as three');
    // Let at least one attempt fail against the refusing proxy.
    await expect
      .poll(() => options.events.filter((event) => event.type === 'reconnecting').length, { timeout: 10_000 })
      .toBeGreaterThanOrEqual(2);
    proxy.refuse(false);

    await expect(waiting).resolves.toEqual([{ three: 3 }]);
    expect(tunnel.state()).toBe('ready');
    expect(tunnel.localPort).toBe(port);
    await tunnel.close();
  });

  it('notices a silent link through keepalive', async () => {
    const { tunnel, options } = await proxiedTunnel({ keepaliveIntervalMs: 500, keepaliveCountMax: 2 });
    proxy.stall(true);
    try {
      await expect.poll(() => types(options).includes('dropped'), { timeout: 10_000 }).toBe(true);
    } finally {
      proxy.stall(false);
    }
    proxy.cut();
    await expect.poll(() => tunnel.state(), { timeout: 15_000 }).toBe('ready');
    await expect(pgQuery(tunnel.localPort, 'select 4 as four')).resolves.toEqual([{ four: 4 }]);
    await tunnel.close();
  });

  it('closing while reconnecting stops for good', async () => {
    const { tunnel, options } = await proxiedTunnel();
    proxy.refuse(true);
    try {
      proxy.cut();
      await expect.poll(() => tunnel.state(), { timeout: 5_000 }).toBe('reconnecting');
      await tunnel.close();
      expect(tunnel.state()).toBe('closed');
      expect(types(options).at(-1)).toBe('closed');
      const attempts = options.events.filter((event) => event.type === 'hopConnecting').length;
      await new Promise((resolve) => setTimeout(resolve, 2_500));
      expect(options.events.filter((event) => event.type === 'hopConnecting').length).toBe(attempts);
    } finally {
      proxy.refuse(false);
    }
  });
});
