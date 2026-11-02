import { createFakeDriver, type FakeDriver } from '@suite/driver-api';
import {
  createMemoryTransportPair,
  PROTOCOL_METHODS,
  type ProtocolMethod,
  type ProtocolTransport,
  type WireConnectParams,
} from '@suite/driver-api/protocol';

import { serveDriver, type ServedEngine } from '../src';

// A scripted host for the SDK's tests: it speaks to `serveDriver` over a memory transport pair, records every message
// the driver sends in order, and checks each result against its method's schema, as the core does.

export interface Response {
  id: number | string;
  result?: unknown;
  error?: { code: number; message: string; data?: Record<string, unknown> };
}

export interface Notification {
  method: string;
  params: Record<string, unknown>;
}

export function scriptedHost(transport: ProtocolTransport) {
  let nextId = 0;
  const pending = new Map<number | string, (response: Response) => void>();
  /** Every message from the driver, in order. */
  const received: (Response | Notification)[] = [];
  const listeners = new Set<(note: Notification) => void>();
  transport.onMessage((value) => {
    const message = value as Response & Notification;
    received.push(message);
    if ('id' in message) pending.get(message.id)?.(message);
    else for (const listener of listeners) listener(message);
  });
  const send = (method: string, params: unknown): Promise<Response> => {
    const id = ++nextId;
    const answered = new Promise<Response>((resolve) => pending.set(id, resolve));
    transport.send({ jsonrpc: '2.0', id, method, params });
    return answered;
  };
  return {
    received,
    send,
    /** A request that must succeed; its result is parsed with the method's result schema. */
    async call<M extends ProtocolMethod>(method: M, params: unknown) {
      const response = await send(method, params);
      if (response.error) throw new Error(`${method} failed: ${JSON.stringify(response.error)}`);
      return PROTOCOL_METHODS[method].result.parse(response.result) as unknown;
    },
    notify: (method: string, params: unknown) => transport.send({ jsonrpc: '2.0', method, params }),
    onNotification(cb: (note: Notification) => void): () => void {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    notifications: (method: string) =>
      received.filter((m): m is Notification => 'method' in m && m.method === method),
    raw: (message: unknown) => transport.send(message),
    close: () => transport.close(),
  };
}

export type ScriptedHost = ReturnType<typeof scriptedHost>;

export const wireParams = (overrides: Partial<WireConnectParams> = {}): WireConnectParams => ({
  host: null,
  port: null,
  socketPath: null,
  user: 'u',
  password: null,
  database: 'postgres',
  file: null,
  ssl: { mode: 'disable', ca: null, cert: null, key: null, servername: null },
  options: {},
  readOnly: false,
  applicationName: 'TestApp',
  connectTimeoutMs: 1000,
  statementTimeoutMs: null,
  upstream: null,
  ...overrides,
});

/** The SDK serving `engines` (one fake by default) to a scripted host, which has done the handshake unless told not to. */
export async function start(opts: { engines?: ServedEngine[]; handshake?: boolean } = {}) {
  const fake: FakeDriver = createFakeDriver();
  const engines = opts.engines ?? [{ descriptor: fake.descriptor, bulkTables: true }];
  const [hostSide, driverSide] = createMemoryTransportPair();
  const served = serveDriver(engines, driverSide, { driver: { name: 'Test driver', version: '1.2.3' } });
  const host = scriptedHost(hostSide);
  if (opts.handshake !== false) {
    await host.call('initialize', { protocol: '1.0', maxMessageBytes: 16 * 1024 * 1024 });
    host.notify('initialized', {});
  }
  return { fake, host, closed: served.closed };
}

/** Opens a session on the fake engine and returns its id. */
export async function openSession(host: ScriptedHost, engine = 'fake'): Promise<string> {
  const opened = (await host.call('session.open', { engine, params: wireParams() })) as { sessionId: string };
  return opened.sessionId;
}

export const ms = (n: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, n));
