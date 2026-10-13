import { event, suiteError, method, NoParams, VoidResult, type SuiteErrorCode } from '@suite/contracts';
import { z } from 'zod';

import { createRpcClient, type RpcClient, type RpcClientOptions } from '../client';
import { createRpcServer, type Handlers, type RpcServer, type RpcServerOptions } from '../server';
import {
  createMemoryPair,
  electronPortTransport,
  messagePortTransport,
  type ElectronPortLike,
  type RpcTransport,
} from '../transport';

// A small catalog that exercises every protocol feature without depending on the real one.
export const TEST_METHODS = {
  'math.add': method(z.object({ a: z.number(), b: z.number().default(0) }), z.number(), 'test'),
  'math.fail': method(z.object({ code: z.string(), message: z.string() }), VoidResult, 'test'),
  'math.crash': method(NoParams, VoidResult, 'test'),
  'slow.wait': method(z.object({ ms: z.number() }), z.literal('done'), 'test'),
  'events.emit': method(z.object({ count: z.number().int() }), VoidResult, 'test'),
  'events.badRoute': method(NoParams, VoidResult, 'test'),
  'nested.deep.call': method(NoParams, z.string(), 'test'),
  'app.whoami': method(NoParams, z.string().nullable(), 'test'),
  'app.unimplemented': method(NoParams, VoidResult, 'test'),
  'bad.result': method(NoParams, z.number(), 'test'),
} as const;

export const TEST_EVENTS = {
  'tick.now': event(z.object({ n: z.number() }), 'broadcast'),
  'job.progress': event(z.object({ step: z.number() }), 'origin'),
} as const;

export type TestMethods = typeof TEST_METHODS;
export type TestEvents = typeof TEST_EVENTS;
export type TestClient = RpcClient<TestMethods, TestEvents>;
export type TestServer = RpcServer<TestEvents>;

/** What the handlers saw, for assertions about the server side. */
export interface ServerProbe {
  arrivals: number[];
  signals: AbortSignal[];
}

export function testHandlers(probe: ServerProbe): Handlers<TestMethods, TestEvents> {
  return {
    'math.add': ({ a, b }) => {
      probe.arrivals.push(a);
      return a + b;
    },
    'math.fail': ({ code, message }) => {
      throw suiteError(code as SuiteErrorCode, message, {
        detail: 'the detail',
        hint: 'the hint',
        data: { attempt: 2 },
      });
    },
    'math.crash': () => {
      throw new Error('connect failed: postgres://admin:hunter2@db.internal/prod');
    },
    'slow.wait': ({ ms }, { signal }) =>
      new Promise((resolve, reject) => {
        probe.signals.push(signal);
        const timer = setTimeout(() => resolve('done'), ms);
        signal.addEventListener('abort', () => {
          clearTimeout(timer);
          reject(suiteError('CANCELLED', 'Cancelled'));
        });
      }),
    'events.emit': ({ count }, { emit }) => {
      for (let step = 1; step <= count; step++) emit('job.progress', { step });
      return null;
    },
    'events.badRoute': (_params, { emit }) => {
      // A broadcast event sent through the origin route is a bug; the server refuses it.
      (emit as (event: string, payload: unknown) => void)('tick.now', { n: 1 });
      return null;
    },
    'nested.deep.call': () => 'deep',
    'app.whoami': (_params, { origin }) => origin.windowId,
    'bad.result': () => 'not a number' as unknown as number,
  };
}

export type TransportKind = 'in-memory pair' | 'MessageChannel' | 'Electron MessagePortMain';
export const TRANSPORT_KINDS: TransportKind[] = [
  'in-memory pair',
  'MessageChannel',
  'Electron MessagePortMain',
];

/** Two connected transports of the given kind: [client side, server side]. */
export function transportPair(kind: TransportKind): [RpcTransport, RpcTransport] {
  if (kind === 'in-memory pair') return createMemoryPair();
  if (kind === 'Electron MessagePortMain') {
    const [a, b] = fakeElectronPorts();
    return [electronPortTransport(a), electronPortTransport(b)];
  }
  const channel = new MessageChannel();
  return [messagePortTransport(channel.port1), messagePortTransport(channel.port2)];
}

/**
 * A stand-in for Electron's MessagePortMain: an emitter that delivers only after start(), and tells the other side
 * when one side closes.
 */
export function fakeElectronPorts(): [ElectronPortLike, ElectronPortLike] {
  type Listener = (event: { data: unknown }) => void;
  interface Side {
    message: Set<Listener>;
    close: Set<() => void>;
    started: boolean;
    backlog: unknown[];
    peer: Side | null;
  }
  const make = (): Side => ({
    message: new Set(),
    close: new Set(),
    started: false,
    backlog: [],
    peer: null,
  });
  const a = make();
  const b = make();
  a.peer = b;
  b.peer = a;
  const flush = (side: Side): void => {
    if (!side.started) return;
    for (const data of side.backlog.splice(0)) for (const listener of side.message) listener({ data });
  };
  const port = (side: Side): ElectronPortLike => ({
    postMessage(message) {
      const peer = side.peer!;
      queueMicrotask(() => {
        peer.backlog.push(structuredClone(message));
        flush(peer);
      });
    },
    on(name: 'message' | 'close', listener: Listener | (() => void)) {
      if (name === 'message') side.message.add(listener);
      else side.close.add(listener as () => void);
      return this;
    },
    off(name: 'message' | 'close', listener: Listener | (() => void)) {
      if (name === 'message') side.message.delete(listener);
      else side.close.delete(listener as () => void);
      return this;
    },
    start() {
      side.started = true;
      queueMicrotask(() => flush(side));
    },
    close() {
      for (const listener of side.peer!.close) listener();
    },
  });
  return [port(a), port(b)];
}

export interface Harness {
  server: TestServer;
  probe: ServerProbe;
  /** Connects a new client to the server over a new transport pair. */
  connect(options?: Partial<Omit<RpcClientOptions<TestMethods, TestEvents>, 'transport'>>): TestClient;
  /** A transport pair whose server side is not connected yet. */
  pair(): [RpcTransport, RpcTransport];
  newClient(
    transport: RpcTransport,
    options?: Partial<RpcClientOptions<TestMethods, TestEvents>>,
  ): TestClient;
  /** Closes every client and the server, so no port keeps the test process alive. */
  dispose(): void;
}

export function createHarness(
  kind: TransportKind,
  serverOptions: Partial<RpcServerOptions<TestMethods, TestEvents>> = {},
): Harness {
  const probe: ServerProbe = { arrivals: [], signals: [] };
  const server = createRpcServer({
    methods: TEST_METHODS,
    events: TEST_EVENTS,
    contractVersion: '1.4.0',
    handlers: testHandlers(probe),
    ...serverOptions,
  });
  const clients: TestClient[] = [];
  const transports: RpcTransport[] = [];
  const harness: Harness = {
    server,
    probe,
    pair() {
      const pair = transportPair(kind);
      transports.push(...pair);
      return pair;
    },
    newClient(transport, options = {}) {
      const client = createRpcClient({
        transport,
        methods: TEST_METHODS,
        events: TEST_EVENTS,
        contractVersion: '1.2.3',
        ...options,
      });
      clients.push(client);
      return client;
    },
    connect(options = {}) {
      const [clientSide, serverSide] = harness.pair();
      server.connect(serverSide);
      return harness.newClient(clientSide, options);
    },
    dispose() {
      for (const client of clients) client.close();
      server.close();
      for (const transport of transports) transport.close();
    },
  };
  return harness;
}

/** Waits until queued microtasks and port deliveries have run. */
export const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));
