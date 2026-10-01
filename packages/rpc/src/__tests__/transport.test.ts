import { afterEach, describe, expect, it, vi } from 'vitest';

import type { RpcMessage } from '../protocol';
import {
  createMemoryPair,
  electronPortTransport,
  type ElectronPortLike,
  type RpcTransport,
} from '../transport';

const hello: RpcMessage = { t: 'hello', contractVersion: '1.0.0', role: 'client' };

describe('createMemoryPair', () => {
  const open: RpcTransport[] = [];
  afterEach(() => {
    for (const transport of open.splice(0)) transport.close();
  });
  const pair = (): [RpcTransport, RpcTransport] => {
    const ends = createMemoryPair();
    open.push(...ends);
    return ends;
  };

  it('delivers asynchronously and in order', async () => {
    const [a, b] = pair();
    const received: unknown[] = [];
    b.onMessage((message) => received.push(message));
    a.send({ t: 'cancel', id: 1 });
    a.send({ t: 'cancel', id: 2 });
    expect(received).toEqual([]);
    await vi.waitFor(() =>
      expect(received).toEqual([
        { t: 'cancel', id: 1 },
        { t: 'cancel', id: 2 },
      ]),
    );
  });

  it('holds messages until the receiving side adds a listener, like a port before start()', async () => {
    const [a, b] = pair();
    a.send({ t: 'cancel', id: 1 });
    await new Promise((resolve) => setTimeout(resolve, 5));
    a.send({ t: 'cancel', id: 2 });
    const received: unknown[] = [];
    b.onMessage((message) => received.push(message));
    a.send({ t: 'cancel', id: 3 });
    await vi.waitFor(() => expect(received).toHaveLength(3));
    expect(received).toEqual([1, 2, 3].map((id) => ({ t: 'cancel', id })));
  });

  it('sends structured clones, not shared objects', async () => {
    const [a, b] = pair();
    const payload = { nested: { value: 1 } };
    const received: unknown[] = [];
    b.onMessage((message) => received.push(message));
    a.send({ t: 'evt', event: 'x', payload });
    payload.nested.value = 2;
    await vi.waitFor(() =>
      expect(received).toEqual([{ t: 'evt', event: 'x', payload: { nested: { value: 1 } } }]),
    );
  });

  it('refuses values that cannot cross a port', () => {
    const [a] = pair();
    expect(() => a.send({ t: 'evt', event: 'x', payload: () => undefined })).toThrow();
  });

  it('tells the other side when one side closes, and drops later messages', async () => {
    const [a, b] = pair();
    const closed = vi.fn();
    const received: unknown[] = [];
    b.onClose?.(closed);
    b.onMessage((message) => received.push(message));
    a.close();
    a.send({ t: 'cancel', id: 1 });
    b.send({ t: 'cancel', id: 2 });
    await vi.waitFor(() => expect(closed).toHaveBeenCalledTimes(1));
    expect(received).toEqual([]);
  });
});

describe('electronPortTransport', () => {
  it('works with a parent port, which has neither start() nor close()', () => {
    const listeners = new Set<(event: { data: unknown }) => void>();
    const postMessage = vi.fn();
    const parentPort: ElectronPortLike = {
      postMessage,
      on: (name: string, listener: (event: { data: unknown }) => void) => listeners.add(listener),
      off: (name: string, listener: (event: { data: unknown }) => void) => listeners.delete(listener),
    };
    const transport = electronPortTransport(parentPort);
    const received: unknown[] = [];
    const off = transport.onMessage((message) => received.push(message));
    for (const listener of listeners) listener({ data: hello });
    transport.send(hello);
    off();
    transport.close();
    expect(received).toEqual([hello]);
    expect(postMessage).toHaveBeenCalledWith(hello);
    expect(listeners.size).toBe(0);
  });
});
