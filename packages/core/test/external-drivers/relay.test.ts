import net from 'node:net';

import type { EgressPurpose } from '@suite/contracts';
import { createEgressGate, memoryLedgerSink, type EgressGate } from '@suite/egress';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { openRelay, type Relay } from '#core/external-drivers/relay';
import { recordingLogger } from './fixtures';

// WP 5.1 §3.6: an external driver reaches a remote database through a loopback relay whose upstream is the core's own
// gated socket, so the gate decides and the ledger lists it.

const UPSTREAM = { host: 'db.example.test', port: 5432 };
const purpose: EgressPurpose = {
  applet: 'database',
  reason: 'database',
  source: { kind: 'connection', id: 'c1' },
};

let echo: net.Server;
let echoPort = 0;
const open: net.Socket[] = [];
const relays: Relay[] = [];

beforeEach(async () => {
  echo = net.createServer((socket) => {
    open.push(socket);
    socket.pipe(socket);
  });
  await new Promise<void>((resolve) => echo.listen(0, '127.0.0.1', resolve));
  echoPort = (echo.address() as net.AddressInfo).port;
  // The upstream host "resolves" to the echo server; every other connect is real.
  const { value: realConnect } = Object.getOwnPropertyDescriptor(net.Socket.prototype, 'connect') as {
    value: (this: net.Socket, ...args: unknown[]) => net.Socket;
  };
  vi.spyOn(net.Socket.prototype, 'connect').mockImplementation(function (
    this: net.Socket,
    ...args: unknown[]
  ) {
    const [first, second] = args;
    const host = typeof first === 'object' && first !== null ? (first as { host?: string }).host : second;
    if (host === UPSTREAM.host) return realConnect.call(this, echoPort, '127.0.0.1');
    return realConnect.apply(this, args);
  });
});

afterEach(async () => {
  for (const relay of relays.splice(0)) await relay.close();
  for (const socket of open.splice(0)) socket.destroy();
  await new Promise<void>((resolve) => echo.close(() => resolve()));
  vi.restoreAllMocks();
});

const newGate = (allowed = true): EgressGate => {
  const gate = createEgressGate({ sink: memoryLedgerSink() });
  if (allowed) gate.allow({ ...UPSTREAM, protocol: 'tcp', purpose });
  return gate;
};

const relayFor = async (gate: EgressGate, maxSockets = 8): Promise<Relay> => {
  const relay = await openRelay(
    { ...UPSTREAM, socketPath: null, socketFactory: () => gate.socket(purpose) },
    { maxSockets, logger: recordingLogger() },
  );
  if (!relay) throw new Error('expected a relay');
  relays.push(relay);
  return relay;
};

const dial = (relay: Relay): Promise<net.Socket> =>
  new Promise((resolve, reject) => {
    const socket = net.connect(relay.port, relay.host, () => resolve(socket));
    socket.once('error', reject);
    open.push(socket);
  });
const closed = (socket: net.Socket): Promise<void> =>
  new Promise((resolve) => (socket.destroyed ? resolve() : socket.once('close', () => resolve())));
const echoed = (socket: net.Socket, text: string): Promise<string> =>
  new Promise((resolve) => {
    socket.once('data', (data: Buffer) => resolve(data.toString()));
    socket.write(text);
  });

describe('openRelay', () => {
  it('listens on 127.0.0.1 and round-trips bytes to an allowed upstream through the gate, which lists it', async () => {
    const gate = newGate();
    const relay = await relayFor(gate);
    expect(relay.host).toBe('127.0.0.1');
    const socket = await dial(relay);
    expect(await echoed(socket, 'ping')).toBe('ping');
    expect(gate.ledger().find((row) => row.host === UPSTREAM.host)).toMatchObject({ port: 5432, count: 1 });
  });

  it('counts the sockets it accepted', async () => {
    const relay = await relayFor(newGate());
    expect(relay.accepted()).toBe(0);
    const first = await dial(relay);
    await echoed(first, 'a');
    expect(relay.accepted()).toBe(1);
    const second = await dial(relay);
    await echoed(second, 'b');
    expect(relay.accepted()).toBe(2);
  });

  it('destroys the downstream socket when the gate denies the host, and keeps EGRESS_DENIED', async () => {
    const gate = newGate(false);
    const relay = await relayFor(gate);
    const socket = await dial(relay);
    await closed(socket);
    expect(relay.lastError()).toMatchObject({ code: 'EGRESS_DENIED' });
    expect(gate.ledger().find((row) => row.host === UPSTREAM.host)).toMatchObject({ blocked: 1 });
  });

  it('keeps EGRESS_DENIED as the last error when a later socket fails otherwise', async () => {
    const gate = newGate(false);
    let calls = 0;
    const relay = await openRelay(
      {
        ...UPSTREAM,
        socketPath: null,
        socketFactory: () => {
          calls += 1;
          if (calls === 1) return gate.socket(purpose);
          const failing = new net.Socket();
          failing.connect = (() => {
            process.nextTick(() => failing.destroy(new Error('connect ECONNREFUSED')));
            return failing;
          });
          return failing;
        },
      },
      { maxSockets: 8, logger: recordingLogger() },
    );
    if (!relay) throw new Error('expected a relay');
    relays.push(relay);
    await closed(await dial(relay));
    await closed(await dial(relay));
    expect(calls).toBe(2);
    expect(relay.lastError()).toMatchObject({ code: 'EGRESS_DENIED' });
  });

  it('closes a socket past the limit, and keeps the others', async () => {
    const relay = await relayFor(newGate(), 2);
    const [first, second] = [await dial(relay), await dial(relay)];
    await Promise.all([echoed(first, 'a'), echoed(second, 'b')]);
    const third = await dial(relay);
    await closed(third);
    expect(await echoed(first, 'still')).toBe('still');
  });

  it('ends every socket when it closes', async () => {
    const relay = await relayFor(newGate());
    const socket = await dial(relay);
    await echoed(socket, 'a');
    await relay.close();
    await closed(socket);
    await expect(dial(relay)).rejects.toThrow();
  });

  it('gives no relay for a loopback host or a Unix socket', async () => {
    const logger = recordingLogger();
    const gate = newGate();
    const socketFactory = () => gate.socket(purpose);
    for (const host of ['127.0.0.1', 'localhost', '::1'])
      expect(
        await openRelay({ host, port: 5432, socketPath: null, socketFactory }, { maxSockets: 8, logger }),
      ).toBeNull();
    expect(
      await openRelay(
        { host: null, port: null, socketPath: '/tmp/.s.PGSQL.5432', socketFactory },
        { maxSockets: 8, logger },
      ),
    ).toBeNull();
  });

  it('fails closed without a gated socket factory for a remote host', async () => {
    await expect(
      openRelay({ ...UPSTREAM, socketPath: null }, { maxSockets: 8, logger: recordingLogger() }),
    ).rejects.toMatchObject({ code: 'INTERNAL' });
  });
});
