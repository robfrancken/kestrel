import { CONTRACT_VERSION, suiteError } from '@suite/contracts';
import { CONNECTION_IDS, createMockCore, type MockCore } from '@suite/mock-core/testing';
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
      return Promise.reject(suiteError('CORE_RESTARTED', 'gone', { retryable: false }));
    });
    const waiting = connection.client.app.info();
    await connection.start();
    expect(connection.status.value).toBe('failed');
    expect(attempts).toBe(1);
    await expect(waiting).rejects.toMatchObject({ code: 'CORE_RESTARTED', message: 'gone' });
  });
});

// C2 gap 2 (spec 01 §9): a call on a connection the core no longer has open reopens it once and retries.
describe('createCoreConnection: reopening a connection the core lost', () => {
  const { localSqlite } = CONNECTION_IDS;

  /** A reopen hook that opens through the same connection, counting its calls. */
  function opener(answer: 'open' | 'decline' | 'nothing' | Error = 'open') {
    const calls: string[] = [];
    const reopen = async (connectionId: string): Promise<boolean> => {
      calls.push(connectionId);
      if (answer instanceof Error) throw answer;
      if (answer === 'decline') return false;
      if (answer === 'open') await connection?.client.connections.open({ id: connectionId });
      return true;
    };
    return { calls, reopen };
  }

  it('reopens and retries the call once', async () => {
    const hook = opener();
    connection = createCoreConnection(mockConnector(), { reopen: hook.reopen });
    await connection.start();
    await expect(connection.client.schema.databases({ connectionId: localSqlite })).resolves.toContain(
      'main',
    );
    expect(hook.calls).toEqual([localSqlite]);
  });

  it('shares one reopen between calls that fail together', async () => {
    const hook = opener();
    connection = createCoreConnection(mockConnector(), { reopen: hook.reopen });
    await connection.start();
    const { client } = connection;
    const calls = [1, 2, 3].map(() => client.schema.databases({ connectionId: localSqlite }));
    await expect(Promise.all(calls)).resolves.toHaveLength(3);
    expect(hook.calls).toEqual([localSqlite]);
  });

  it('rejects with the reopen failure, and with the first error when the hook declines', async () => {
    const cancelled = suiteError('PROMPT_CANCELLED', 'No password entered');
    connection = createCoreConnection(mockConnector(), { reopen: opener(cancelled).reopen });
    await connection.start();
    await expect(connection.client.schema.databases({ connectionId: localSqlite })).rejects.toMatchObject({
      code: 'PROMPT_CANCELLED',
    });
    connection.close();
    connection = createCoreConnection(mockConnector(), { reopen: opener('decline').reopen });
    await connection.start();
    await expect(connection.client.schema.databases({ connectionId: localSqlite })).rejects.toMatchObject({
      code: 'NOT_FOUND',
      data: { reason: 'notOpen' },
    });
  });

  it('retries only once, and leaves other errors alone', async () => {
    const hook = opener('nothing');
    connection = createCoreConnection(mockConnector(), { reopen: hook.reopen });
    await connection.start();
    await expect(connection.client.schema.databases({ connectionId: localSqlite })).rejects.toMatchObject({
      data: { reason: 'notOpen' },
    });
    expect(hook.calls).toHaveLength(1);
    await expect(connection.client.schema.databases({ connectionId: 'no-such' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(hook.calls).toHaveLength(1);
  });
});
