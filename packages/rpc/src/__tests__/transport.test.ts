import { afterEach, describe, expect, it, vi } from 'vitest';

import type { RpcMessage } from '../protocol';
import {
  createMemoryPair,
  electronPortTransport,
  streamTransport,
  type ByteStreamLike,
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

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

type Listener = (value: never) => void;

/** One end of a socket pair: what one end writes, the other receives as bytes. Like Node, an unheard error throws. */
class FakeSocket implements ByteStreamLike {
  peer: FakeSocket | null = null;
  readonly written: string[] = [];
  destroyed = false;
  private readonly listeners = new Map<string, Set<Listener>>();

  on(event: 'data', listener: (chunk: Uint8Array | string) => void): this;
  on(event: 'close' | 'error', listener: () => void): this;
  on(event: string, listener: Listener): this {
    const set = this.listeners.get(event) ?? new Set();
    set.add(listener);
    this.listeners.set(event, set);
    return this;
  }

  off(event: 'data', listener: (chunk: Uint8Array | string) => void): this;
  off(event: 'close' | 'error', listener: () => void): this;
  off(event: string, listener: Listener): this {
    this.listeners.get(event)?.delete(listener);
    return this;
  }

  emit(event: string, value?: unknown): void {
    const set = this.listeners.get(event);
    if (event === 'error' && !set?.size) throw value;
    for (const listener of [...(set ?? [])]) (listener as (value: unknown) => void)(value);
  }

  write(chunk: string): boolean {
    this.written.push(chunk);
    this.peer?.emit('data', bytes(chunk));
    return true;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.emit('close');
    this.peer?.destroy();
  }

  static pair(): [FakeSocket, FakeSocket] {
    const a = new FakeSocket();
    const b = new FakeSocket();
    a.peer = b;
    b.peer = a;
    return [a, b];
  }
}

describe('streamTransport (WP 5.18: the MCP bridge, NDJSON over a local socket)', () => {
  const MAX = 64;
  const caps = { maxInboundBytes: MAX, maxOutboundBytes: MAX };
  const ready = () => new Promise((resolve) => setTimeout(resolve, 0));

  it('carries each message as one JSON line, in order, both ways', async () => {
    const [left, right] = FakeSocket.pair();
    const a = streamTransport(left, caps);
    const b = streamTransport(right, caps);
    const atB: unknown[] = [];
    const atA: unknown[] = [];
    b.onMessage((m) => atB.push(m));
    a.onMessage((m) => atA.push(m));
    a.send({ t: 'cancel', id: 1 });
    a.send({ t: 'cancel', id: 2 });
    b.send(hello);
    await ready();
    expect(atB).toEqual([
      { t: 'cancel', id: 1 },
      { t: 'cancel', id: 2 },
    ]);
    expect(atA).toEqual([hello]);
    expect(left.written).toEqual(['{"t":"cancel","id":1}\n', '{"t":"cancel","id":2}\n']);
  });

  it('joins a line split across chunks and splits lines that share one', async () => {
    const socket = new FakeSocket();
    const transport = streamTransport(socket, caps);
    const received: unknown[] = [];
    transport.onMessage((m) => received.push(m));
    socket.emit('data', bytes('{"t":"cancel","id":1}\n{"t":"can'));
    socket.emit('data', bytes('cel","id":2}\n{"t":"cancel","id":3}\n'));
    await ready();
    expect(received).toEqual([
      { t: 'cancel', id: 1 },
      { t: 'cancel', id: 2 },
      { t: 'cancel', id: 3 },
    ]);
  });

  it('keeps messages until the first listener, as a port does', async () => {
    const socket = new FakeSocket();
    const transport = streamTransport(socket, caps);
    socket.emit('data', bytes('{"t":"cancel","id":1}\n'));
    const received: unknown[] = [];
    transport.onMessage((m) => received.push(m));
    await ready();
    expect(received).toEqual([{ t: 'cancel', id: 1 }]);
  });

  const closes = async (feed: (socket: FakeSocket) => void) => {
    const socket = new FakeSocket();
    const transport = streamTransport(socket, caps);
    const received: unknown[] = [];
    const closed = vi.fn();
    transport.onMessage((m) => received.push(m));
    transport.onClose?.(closed);
    feed(socket);
    await ready();
    expect(socket.destroyed).toBe(true);
    expect(closed).toHaveBeenCalledTimes(1);
    return received;
  };

  it('a line over maxInboundBytes closes the stream, even before its newline arrives', async () => {
    expect(await closes((socket) => socket.emit('data', bytes('x'.repeat(MAX + 1))))).toEqual([]);
    expect(
      await closes((socket) => {
        socket.emit('data', bytes('x'.repeat(MAX)));
        socket.emit('data', bytes('x'));
      }),
    ).toEqual([]);
  });

  it('bad JSON closes the stream, after the lines before it', async () => {
    expect(await closes((socket) => socket.emit('data', bytes('{"t":"cancel","id":1}\n{nope\n')))).toEqual([
      { t: 'cancel', id: 1 },
    ]);
    expect(await closes((socket) => socket.emit('data', bytes('\n')))).toEqual([]);
  });

  it('invalid UTF-8 closes the stream', async () => {
    expect(await closes((socket) => socket.emit('data', new Uint8Array([0x22, 0xff, 0x22, 0x0a])))).toEqual(
      [],
    );
  });

  it('closes rather than send a line over maxOutboundBytes', () => {
    const socket = new FakeSocket();
    const transport = streamTransport(socket, caps);
    transport.send({ t: 'evt', event: 'x', payload: 'y'.repeat(MAX) });
    expect(socket.written).toEqual([]);
    expect(socket.destroyed).toBe(true);
  });

  it('caps each direction on its own: a reply may be longer than a request (review of #421)', async () => {
    const [left, right] = FakeSocket.pair();
    // The server takes short requests and sends long replies; the client the reverse.
    const server = streamTransport(left, { maxInboundBytes: MAX, maxOutboundBytes: MAX * 4 });
    const client = streamTransport(right, { maxInboundBytes: MAX * 4, maxOutboundBytes: MAX });
    const atClient: unknown[] = [];
    client.onMessage((m) => atClient.push(m));
    server.onMessage(() => undefined);
    const long = { t: 'evt' as const, event: 'x', payload: 'y'.repeat(MAX * 2) };
    server.send(long);
    await ready();
    expect(atClient).toEqual([long]);
    // A request as long as that reply is refused on the client's side before it is written.
    client.send(long);
    expect(right.written).toEqual([]);
    expect(right.destroyed).toBe(true);
  });

  it('the server closes on a request over its inbound cap even when its outbound cap is larger', async () => {
    const socket = new FakeSocket();
    const transport = streamTransport(socket, { maxInboundBytes: MAX, maxOutboundBytes: MAX * 4 });
    const closed = vi.fn();
    transport.onClose?.(closed);
    socket.emit('data', bytes('x'.repeat(MAX + 1)));
    await ready();
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('reports the other side going away once, and sends nothing after', () => {
    const [left, right] = FakeSocket.pair();
    const a = streamTransport(left, caps);
    const closed = vi.fn();
    a.onClose?.(closed);
    right.destroy();
    // A late socket error is swallowed: Node would throw an error event nobody listens to.
    left.emit('error', new Error('EPIPE'));
    expect(closed).toHaveBeenCalledTimes(1);
    a.send(hello);
    expect(left.written).toEqual([]);
  });
});
