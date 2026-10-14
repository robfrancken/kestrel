import net from 'node:net';

import { suiteError } from '@suite/contracts';
import type { ConnectParams } from '@suite/driver-api';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { connectMysql } from '../src/connect';

// ConnectParams.socketFactory (suite principles §3.2): with it set, mysql2 gets a socket from the core's egress gate,
// connected by the driver, instead of opening its own.

const params = (overrides: Partial<ConnectParams> = {}): ConnectParams => ({
  host: 'db.example.com',
  port: 3306,
  socketPath: null,
  user: 'ada',
  password: 'pw',
  database: null,
  file: null,
  ssl: { mode: 'disable', ca: null, cert: null, key: null, servername: null },
  options: {},
  readOnly: false,
  applicationName: 'TestApp',
  connectTimeoutMs: 5000,
  statementTimeoutMs: null,
  ...overrides,
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('connectMysql and socketFactory', () => {
  it('connects the factory’s socket to host:port, with keepalive and no delay, and opens no other', async () => {
    const connectSpy = vi.spyOn(net.Socket.prototype, 'connect');
    const connects: unknown[][] = [];
    let made: net.Socket | null = null;
    const socketFactory = vi.fn(() => {
      const socket = new net.Socket();
      const keepAlive = vi.spyOn(socket, 'setKeepAlive');
      const noDelay = vi.spyOn(socket, 'setNoDelay');
      socket.connect = ((...args: unknown[]) => {
        connects.push(args);
        expect(keepAlive).toHaveBeenCalledWith(true);
        expect(noDelay).toHaveBeenCalledWith(true);
        return socket.destroy(suiteError('EGRESS_DENIED', 'blocked a connection to db.example.com:3306'));
      });
      made = socket;
      return socket;
    });
    await expect(
      connectMysql(params({ socketFactory }), new AbortController().signal, 'mysql'),
    ).rejects.toMatchObject({
      code: 'EGRESS_DENIED',
    });
    expect(socketFactory).toHaveBeenCalledTimes(1);
    expect(made).not.toBeNull();
    expect(connects).toEqual([[3306, 'db.example.com']]);
    expect(connectSpy).not.toHaveBeenCalled();
  });

  it('keeps its own socket for a Unix socket path', async () => {
    const socketFactory = vi.fn(() => new net.Socket());
    await expect(
      connectMysql(
        params({ socketPath: '/nonexistent/mysql.sock', socketFactory }),
        new AbortController().signal,
        'mysql',
      ),
    ).rejects.toMatchObject({ code: expect.any(String) as string });
    expect(socketFactory).not.toHaveBeenCalled();
  });
});
