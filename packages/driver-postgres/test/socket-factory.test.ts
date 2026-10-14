import net from 'node:net';

import { suiteError } from '@suite/contracts';
import type { ConnectParams } from '@suite/driver-api';
import type pg from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { sendCancelRequest } from '../src/cancel';
import { connectPostgres, pgClientConfig } from '../src/connect';

// ConnectParams.socketFactory (suite principles §3.2): with it set, every TCP connection the driver makes, the
// protocol-level cancel request included, uses a socket from the core's egress gate.

const params = (overrides: Partial<ConnectParams> = {}): ConnectParams => ({
  host: 'db.example.com',
  port: 5432,
  socketPath: null,
  user: 'ada',
  password: 'pw',
  database: 'shop',
  file: null,
  ssl: { mode: 'disable', ca: null, cert: null, key: null, servername: null },
  options: {},
  readOnly: false,
  applicationName: 'TestApp',
  connectTimeoutMs: 5000,
  statementTimeoutMs: null,
  ...overrides,
});

/** A factory whose sockets refuse to connect, as the gate's do for a host nothing allows. */
function refusingFactory() {
  const connects: unknown[][] = [];
  const socketFactory = vi.fn(() => {
    const socket = new net.Socket();
    socket.connect = (...args: unknown[]) => {
      connects.push(args);
      return socket.destroy(suiteError('EGRESS_DENIED', 'blocked a connection to db.example.com:5432'));
    };
    return socket;
  });
  return { socketFactory, connects };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('pgClientConfig and socketFactory', () => {
  it('hands pg a stream function that takes a socket from the factory', () => {
    const socket = new net.Socket();
    const config = pgClientConfig(params({ socketFactory: () => socket }));
    expect(typeof config.stream).toBe('function');
    expect((config.stream as () => unknown)()).toBe(socket);
  });

  it('leaves pg its own socket without a factory, and for a Unix socket', () => {
    expect(pgClientConfig(params()).stream).toBeUndefined();
    const unix = params({ socketPath: '/var/run/postgresql', socketFactory: () => new net.Socket() });
    expect(pgClientConfig(unix).stream).toBeUndefined();
    // pg reads a host that is a directory as the socket's folder, as libpq does.
    const folder = params({ host: '/var/run/postgresql', socketFactory: () => new net.Socket() });
    expect(pgClientConfig(folder).stream).toBeUndefined();
  });
});

describe('connectPostgres and socketFactory', () => {
  it('connects only through the factory: a refusal is the gate’s error, and no raw socket opens', async () => {
    const connectSpy = vi.spyOn(net.Socket.prototype, 'connect');
    const { socketFactory, connects } = refusingFactory();
    await expect(
      connectPostgres(params({ socketFactory }), new AbortController().signal),
    ).rejects.toMatchObject({
      code: 'EGRESS_DENIED',
    });
    expect(socketFactory).toHaveBeenCalledTimes(1);
    expect(connects).toEqual([[5432, 'db.example.com']]);
    expect(connectSpy).not.toHaveBeenCalled();
  });
});

describe('sendCancelRequest and socketFactory', () => {
  const client = { host: 'db.example.com', port: 5432, processID: 42, secretKey: 7 } as unknown as pg.Client;

  it('sends the cancel request over a socket from the factory', async () => {
    const connectSpy = vi.spyOn(net.Socket.prototype, 'connect');
    const { socketFactory, connects } = refusingFactory();
    await sendCancelRequest(client, socketFactory);
    expect(socketFactory).toHaveBeenCalledTimes(1);
    expect(connects).toEqual([[5432, 'db.example.com']]);
    expect(connectSpy).not.toHaveBeenCalled();
  });
});
