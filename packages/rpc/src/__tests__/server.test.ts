import { afterEach, describe, expect, it, vi } from 'vitest';

import type { RpcMessage } from '../protocol';
import { createRpcServer } from '../server';
import { createMemoryPair, type RpcTransport } from '../transport';
import { TEST_EVENTS, TEST_METHODS, testHandlers } from './fixture';

// The server's side of spec 02 §4.2, driven with raw protocol messages.
describe('RPC server', () => {
  const open: RpcTransport[] = [];
  afterEach(() => {
    for (const transport of open.splice(0)) transport.close();
  });

  function rawClient(admit?: (origin: { id: string }, method: string) => boolean): {
    send: (message: unknown) => void;
    received: RpcMessage[];
    closed: () => boolean;
  } {
    const server = createRpcServer({
      methods: TEST_METHODS,
      events: TEST_EVENTS,
      contractVersion: '1.0.0',
      handlers: testHandlers({ arrivals: [], signals: [] }),
      ...(admit ? { admit } : {}),
    });
    const [clientSide, serverSide] = createMemoryPair();
    open.push(clientSide, serverSide);
    server.connect(serverSide);
    const received: RpcMessage[] = [];
    let closed = false;
    clientSide.onMessage((message) => received.push(message as RpcMessage));
    clientSide.onClose?.(() => (closed = true));
    return { send: (message) => clientSide.send(message as RpcMessage), received, closed: () => closed };
  }

  describe('admit (WP 5.18, review of #421: the MCP bridge closes a call before prove without a reply)', () => {
    it('serves a request admit lets through', async () => {
      const seen: string[] = [];
      const client = rawClient((_origin, method) => (seen.push(method), true));
      client.send({ t: 'hello', contractVersion: '1.0.0', role: 'client' });
      client.send({ t: 'req', id: 1, method: 'math.add', params: { a: 1, b: 2 } });
      await vi.waitFor(() => expect(client.received).toHaveLength(2));
      expect(client.received[1]).toMatchObject({ t: 'res', id: 1, ok: true });
      expect(seen).toEqual(['math.add']);
    });

    it('disconnects without a reply when admit says no, before the hello and before the catalog lookup', async () => {
      for (const method of ['math.add', 'no.such.method']) {
        const client = rawClient(() => false);
        client.send({ t: 'req', id: 1, method, params: { a: 1, b: 2 } });
        await vi.waitFor(() => expect(client.closed(), method).toBe(true));
        expect(client.received, method).toEqual([]);
      }
      const late = rawClient(() => false);
      late.send({ t: 'hello', contractVersion: '1.0.0', role: 'client' });
      late.send({ t: 'req', id: 1, method: 'no.such.method' });
      await vi.waitFor(() => expect(late.closed()).toBe(true));
      expect(late.received).toEqual([{ t: 'hello', contractVersion: '1.0.0', role: 'server' }]);
    });

    it('asks admit with the connection that sent the request', async () => {
      const origins: string[] = [];
      const client = rawClient((origin) => (origins.push(origin.id), true));
      client.send({ t: 'hello', contractVersion: '1.0.0', role: 'client' });
      client.send({ t: 'req', id: 1, method: 'math.add', params: { a: 1, b: 2 } });
      await vi.waitFor(() => expect(origins).toHaveLength(1));
      expect(origins[0]).toMatch(/^c\d+$/);
    });
  });

  it('answers a client hello with its own', async () => {
    const client = rawClient();
    client.send({ t: 'hello', contractVersion: '1.0.0', role: 'client' });
    await vi.waitFor(() =>
      expect(client.received).toEqual([{ t: 'hello', contractVersion: '1.0.0', role: 'server' }]),
    );
  });

  it('answers every request with CONTRACT_MISMATCH after a hello with another major version', async () => {
    const client = rawClient();
    client.send({ t: 'hello', contractVersion: '2.1.0', role: 'client' });
    client.send({ t: 'req', id: 1, method: 'math.add', params: { a: 1, b: 2 } });
    client.send({ t: 'req', id: 2, method: 'nested.deep.call' });
    await vi.waitFor(() => expect(client.received).toHaveLength(3));
    expect(client.received.slice(1)).toMatchObject([
      { t: 'res', id: 1, ok: false, error: { code: 'CONTRACT_MISMATCH' } },
      { t: 'res', id: 2, ok: false, error: { code: 'CONTRACT_MISMATCH' } },
    ]);
  });

  it('treats a version string it cannot parse as a mismatch', async () => {
    const client = rawClient();
    client.send({ t: 'hello', contractVersion: 'banana', role: 'client' });
    client.send({ t: 'req', id: 1, method: 'math.add', params: { a: 1 } });
    await vi.waitFor(() => expect(client.received).toHaveLength(2));
    expect(client.received[1]).toMatchObject({ ok: false, error: { code: 'CONTRACT_MISMATCH' } });
  });

  it('refuses a request sent before the hello', async () => {
    const client = rawClient();
    client.send({ t: 'req', id: 1, method: 'math.add', params: { a: 1 } });
    await vi.waitFor(() => expect(client.received).toHaveLength(1));
    expect(client.received[0]).toMatchObject({
      ok: false,
      error: { code: 'CONTRACT_MISMATCH', message: 'The client sent a request before its hello.' },
    });
  });

  it('ignores malformed and foreign messages', async () => {
    const client = rawClient();
    client.send({ t: 'hello', contractVersion: '1.0.0', role: 'client' });
    client.send({ type: 'window-port', windowId: 'w1' });
    client.send({ t: 'req', id: 'x', method: 'math.add' });
    client.send('hello');
    client.send({ t: 'req', id: 5, method: 'math.add', params: { a: 5 } });
    await vi.waitFor(() => expect(client.received).toHaveLength(2));
    expect(client.received[1]).toEqual({ t: 'res', id: 5, ok: true, result: 5 });
  });

  it('does not inherit catalog entries from Object.prototype', async () => {
    const client = rawClient();
    client.send({ t: 'hello', contractVersion: '1.0.0', role: 'client' });
    client.send({ t: 'req', id: 1, method: 'toString' });
    client.send({ t: 'req', id: 2, method: '__proto__' });
    await vi.waitFor(() => expect(client.received).toHaveLength(3));
    expect(
      client.received.slice(1).map((message) => message.t === 'res' && !message.ok && message.error.code),
    ).toEqual(['UNSUPPORTED', 'UNSUPPORTED']);
  });

  it('disconnects every connection even when one port’s close throws', () => {
    const server = createRpcServer({
      methods: TEST_METHODS,
      events: TEST_EVENTS,
      contractVersion: '1.0.0',
      handlers: testHandlers({ arrivals: [], signals: [] }),
    });
    const [clientA, serverA] = createMemoryPair();
    const [clientB, serverB] = createMemoryPair();
    open.push(clientA, clientB, serverB);
    server.connect(serverA);
    server.connect(serverB);
    expect(server.connections()).toHaveLength(2);

    // A dead or destroyed port (e.g. a destroyed Electron MessagePortMain) must not stop the rest of `close()`'s
    // loop from disconnecting every other connection (spec 04 §7).
    serverA.close = () => {
      throw new Error('port already destroyed');
    };

    expect(() => server.close()).not.toThrow();
    expect(server.connections()).toHaveLength(0);
  });

  it('keeps broadcasting to the other connections when one connection’s send throws', async () => {
    const server = createRpcServer({
      methods: TEST_METHODS,
      events: TEST_EVENTS,
      contractVersion: '1.0.0',
      handlers: testHandlers({ arrivals: [], signals: [] }),
    });
    const [clientA, serverA] = createMemoryPair();
    const [clientB, serverB] = createMemoryPair();
    open.push(clientA, serverA, clientB, serverB);
    server.connect(serverA);
    server.connect(serverB);
    const receivedB: RpcMessage[] = [];
    clientB.onMessage((message) => receivedB.push(message as RpcMessage));
    clientA.send({ t: 'hello', contractVersion: '1.0.0', role: 'client' });
    clientB.send({ t: 'hello', contractVersion: '1.0.0', role: 'client' });
    await vi.waitFor(() => expect(receivedB).toHaveLength(1));

    // A dead or hostile port must not stop the broadcast from reaching everyone else (spec 04 §7).
    serverA.send = () => {
      throw new Error('dead port');
    };

    expect(() => server.broadcast('tick.now', { n: 1 })).not.toThrow();
    await vi.waitFor(() => expect(receivedB).toHaveLength(2));
    expect(receivedB[1]).toEqual({ t: 'evt', event: 'tick.now', payload: { n: 1 } });
  });
});
