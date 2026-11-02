import net from 'node:net';

import type { ConnectParams } from '@suite/driver-api';
import { afterEach, describe, expect, it } from 'vitest';

import { connectPostgres } from '#driver-postgres/connect';

// WP 5.19 §3.5 for Postgres, as MySQL does (review of #514): a cloud sign-in's token goes only over TLS. TLS mode
// `prefer` falls back to plain TCP when the server has no TLS; with a `cloudToken` it doesn't, so the token never
// crosses a plain connection. Against a local server that refuses TLS and then asks for a cleartext password.

const TOKEN = 'rds-iam-token-7c2e';
const SSL_REQUEST = 80877103;

interface PlainServer {
  port: number;
  /** Connections opened, TLS attempts included. */
  connections: number;
  /** The passwords sent in clear. */
  passwords: string[];
}

let server: net.Server | null = null;
afterEach(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = null;
});

/** Answers an SSLRequest with "no TLS", and a startup packet with a request for the password in clear. */
async function plainServer(): Promise<PlainServer> {
  const state: PlainServer = { port: 0, connections: 0, passwords: [] };
  server = net.createServer((socket) => {
    state.connections++;
    socket.on('error', () => undefined);
    socket.on('data', (data) => {
      if (data.length === 8 && data.readInt32BE(4) === SSL_REQUEST) return void socket.end('N');
      if (data[0] === 0x70) {
        // PasswordMessage: 'p', a length, the password and a NUL.
        state.passwords.push(data.subarray(5, data.length - 1).toString('utf8'));
        return void socket.destroy();
      }
      // AuthenticationCleartextPassword.
      const auth = Buffer.alloc(9);
      auth.write('R', 0);
      auth.writeInt32BE(8, 1);
      auth.writeInt32BE(3, 5);
      socket.write(auth);
    });
  });
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  state.port = (server.address() as net.AddressInfo).port;
  return state;
}

const params = (port: number, overrides: Partial<ConnectParams> = {}): ConnectParams => ({
  host: '127.0.0.1',
  port,
  socketPath: null,
  user: 'iam_user',
  password: TOKEN,
  database: 'postgres',
  file: null,
  ssl: { mode: 'prefer', ca: null, cert: null, key: null, servername: null },
  options: {},
  readOnly: false,
  applicationName: 'test',
  connectTimeoutMs: 5000,
  statementTimeoutMs: null,
  ...overrides,
});
const signal = () => new AbortController().signal;

describe('a cloud sign-in’s token under TLS mode prefer', () => {
  it.each(['awsRdsIam', 'azureEntra'] as const)(
    '%s: no plain retry when the server has no TLS, so the token is never sent',
    async (cloudToken) => {
      const plain = await plainServer();
      await expect(connectPostgres(params(plain.port, { cloudToken }), signal())).rejects.toMatchObject({
        code: 'TLS_ERROR',
        hint: expect.stringContaining('TLS') as string,
      });
      expect(plain.connections).toBe(1);
      expect(plain.passwords).toEqual([]);
    },
  );

  it('an ordinary password still takes the plain retry to this computer', async () => {
    const plain = await plainServer();
    await expect(connectPostgres(params(plain.port, { password: 'pw' }), signal())).rejects.toBeDefined();
    expect(plain.connections).toBe(2);
    expect(plain.passwords).toEqual(['pw']);
  });
});
