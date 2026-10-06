import { CONTRACT_VERSION, ftError } from '@suite/contracts';
import { createMockCore, type MockCore } from '@suite/mock-core/testing';
import { createMemoryPair, type RpcTransport } from '@suite/rpc';
import { afterEach, describe, expect, it } from 'vitest';

import { createCoreConnection, type CoreConnection } from '../core';

// The core client's edge cases (WP 0.4 item 2, spec 01 §5.3): calls wait across reconnects, and never hang once the
// connection can't come back.

let mock: MockCore | null = null;
let connection: CoreConnection | null = null;
afterEach(() => {
  connection?.close();
  mock?.close();
  mock = null;
  connection = null;
});

const mockConnector = (): (() => Promise<RpcTransport>) => {
  mock = createMockCore();
  const core = mock;
  return () => {
    const [client, server] = createMemoryPair();
    core.connect(server);
    return Promise.resolve(client);
  };
};

/** A core that answers the handshake with another contract major. */
const mismatchedConnector = (): Promise<RpcTransport> => {
  const [client, server] = createMemoryPair();
  server.onMessage((message) => {
    if ((message as { t?: string }).t === 'hello')
      server.send({ t: 'hello', contractVersion: '99.0.0', role: 'server', windowId: 'w1' } as never);
  });
  return Promise.resolve(client);
};

describe('createCoreConnection', () => {
  it('a call made just as the connection is replaced waits for the new one', async () => {
    connection = createCoreConnection(mockConnector());
    await connection.start();
    const info = connection.client.app.info();
    connection.reconnect();
    await expect(info).resolves.toMatchObject({ contractVersion: CONTRACT_VERSION });
  });

  it('close() rejects calls that are waiting, and every later call', async () => {
    connection = createCoreConnection(() => new Promise<RpcTransport>(() => undefined));
    void connection.start();
    const waiting = connection.client.app.info();
    connection.close();
    await expect(waiting).rejects.toMatchObject({ code: 'CORE_RESTARTED' });
    await expect(connection.client.app.info()).rejects.toMatchObject({ code: 'CORE_RESTARTED' });
  });

  it('a version mismatch rejects waiting calls with CONTRACT_MISMATCH', async () => {
    connection = createCoreConnection(mismatchedConnector);
    const waiting = connection.client.app.info();
    await connection.start();
    expect(connection.status.value).toBe('mismatch');
    await expect(waiting).rejects.toMatchObject({ code: 'CONTRACT_MISMATCH' });
    await expect(connection.client.app.info()).rejects.toMatchObject({ code: 'CONTRACT_MISMATCH' });
  });

  it('stops retrying when the connector fails for good, and rejects calls with its error', async () => {
    let attempts = 0;
    connection = createCoreConnection(() => {
      attempts++;
      return Promise.reject(ftError('CORE_RESTARTED', 'gone', { retryable: false }));
    });
    const waiting = connection.client.app.info();
    await connection.start();
    expect(connection.status.value).toBe('failed');
    expect(attempts).toBe(1);
    await expect(waiting).rejects.toMatchObject({ code: 'CORE_RESTARTED', message: 'gone' });
  });
});
