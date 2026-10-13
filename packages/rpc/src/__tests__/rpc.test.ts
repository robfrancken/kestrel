import { SuiteErrorException, isSuiteError, method, NoParams } from '@suite/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { createRpcClient } from '../client';
import type { RpcMessage } from '../protocol';
import { createRpcServer } from '../server';
import { createMemoryPair, type RpcTransport } from '../transport';
import { createHarness, settle, TRANSPORT_KINDS, type Harness, type TestClient } from './fixture';

// Spec 02 §4, run over the in-memory pair, a real MessageChannel and a MessagePortMain stand-in (WP 0.2 acceptance
// criterion 2).
describe.each(TRANSPORT_KINDS)('RPC over %s', (kind) => {
  let harness: Harness;
  let client: TestClient;

  beforeEach(() => {
    harness = createHarness(kind);
    client = harness.connect({ windowId: 'w1' });
  });
  afterEach(() => harness.dispose());

  describe('requests', () => {
    it('round-trips a request through the typed proxy', async () => {
      await expect(client.math.add({ a: 2, b: 3 })).resolves.toBe(5);
    });

    it('passes the parsed params to the handler, defaults included', async () => {
      await expect(client.math.add({ a: 7 })).resolves.toBe(7);
    });

    it('calls a method nested more than one level deep', async () => {
      await expect(client.nested.deep.call()).resolves.toBe('deep');
    });

    it('resolves void methods with null', async () => {
      await expect(client.events.emit({ count: 0 })).resolves.toBeNull();
    });

    it('tells the handler which window sent the request', async () => {
      await expect(client.app.whoami()).resolves.toBe('w1');
    });

    it('resolves `ready` after the handshake', async () => {
      await expect(client.ready).resolves.toBeUndefined();
    });

    it('is not mistaken for a promise', async () => {
      expect((client as unknown as { then?: unknown }).then).toBeUndefined();
      expect((client.math as unknown as { then?: unknown }).then).toBeUndefined();
      await expect(Promise.resolve(client)).resolves.toBe(client);
    });
  });

  describe('errors', () => {
    it('rejects with the handler’s SuiteError, every field intact', async () => {
      const error: unknown = await client.math
        .fail({ code: 'NOT_FOUND', message: 'No such table' })
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(SuiteErrorException);
      expect(isSuiteError(error)).toBe(true);
      expect(error).toMatchObject({
        code: 'NOT_FOUND',
        message: 'No such table',
        detail: 'the detail',
        hint: 'the hint',
        retryable: false,
        data: { attempt: 2 },
      });
    });

    it('turns an unknown error into INTERNAL without leaking its text', async () => {
      const error: unknown = await client.math.crash().catch((e: unknown) => e);
      expect(error).toMatchObject({ code: 'INTERNAL', message: 'Internal error' });
      expect(JSON.stringify(error)).not.toContain('hunter2');
    });

    it('answers UNSUPPORTED for a catalog method without a handler', async () => {
      await expect(client.app.unimplemented()).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    });

    it('answers UNSUPPORTED for a method that is not in the catalog', async () => {
      const loose = client as unknown as { nope: { never: () => Promise<unknown> } };
      await expect(loose.nope.never()).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    });

    it('dispatches toString/valueOf as RPC calls instead of resolving them from Object.prototype', async () => {
      const loose = client as unknown as {
        toString: () => Promise<unknown>;
        valueOf: () => Promise<unknown>;
      };
      await expect(loose.toString()).rejects.toMatchObject({ code: 'UNSUPPORTED' });
      await expect(loose.valueOf()).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    });

    it('rejects bad params with INVALID_INPUT and names the field', async () => {
      const error: unknown = await client.math.add({ a: 'one' } as never).catch((e: unknown) => e);
      expect(error).toMatchObject({ code: 'INVALID_INPUT' });
      const { detail, data } = error as SuiteErrorException;
      expect(detail).toContain('a:');
      expect(data).toEqual({ issues: [expect.objectContaining({ path: ['a'] })] });
      expect(harness.probe.arrivals).toEqual([]);
    });
  });

  describe('cancellation', () => {
    it('rejects with CANCELLED and aborts the handler’s signal', async () => {
      const controller = new AbortController();
      const call = client.slow.wait({ ms: 10_000 }, { signal: controller.signal });
      await vi.waitFor(() => expect(harness.probe.signals).toHaveLength(1));
      controller.abort();
      await expect(call).rejects.toMatchObject({ code: 'CANCELLED' });
      await vi.waitFor(() => expect(harness.probe.signals[0]?.aborted).toBe(true));
    });

    it('rejects at once, sending nothing, when the signal is already aborted', async () => {
      await expect(client.slow.wait({ ms: 1 }, { signal: AbortSignal.abort() })).rejects.toMatchObject({
        code: 'CANCELLED',
      });
      await settle();
      expect(harness.probe.signals).toHaveLength(0);
    });

    it('ignores an abort after the response arrived', async () => {
      const controller = new AbortController();
      await expect(client.slow.wait({ ms: 1 }, { signal: controller.signal })).resolves.toBe('done');
      controller.abort();
      await expect(client.math.add({ a: 1, b: 1 })).resolves.toBe(2);
    });

    it('aborts in-flight handlers when the server disconnects the client', async () => {
      const call = client.slow.wait({ ms: 10_000 });
      call.catch(() => undefined);
      await vi.waitFor(() => expect(harness.probe.signals).toHaveLength(1));
      for (const origin of harness.server.connections()) harness.server.disconnect(origin);
      expect(harness.probe.signals[0]?.aborted).toBe(true);
    });
  });

  describe('events', () => {
    it('broadcasts to every client that completed the handshake', async () => {
      const other = harness.connect();
      await Promise.all([client.ready, other.ready]);
      const seen: string[] = [];
      client.on('tick.now', ({ n }) => seen.push(`client ${n}`));
      other.on('tick.now', ({ n }) => seen.push(`other ${n}`));
      harness.server.broadcast('tick.now', { n: 1 });
      await vi.waitFor(() => expect(seen.sort()).toEqual(['client 1', 'other 1']));
    });

    it('routes origin events only to the window whose request caused them', async () => {
      const other = harness.connect();
      const mine: number[] = [];
      const theirs: number[] = [];
      client.on('job.progress', ({ step }) => mine.push(step));
      other.on('job.progress', ({ step }) => theirs.push(step));
      await client.events.emit({ count: 2 });
      await other.ready;
      await settle();
      expect(mine).toEqual([1, 2]);
      expect(theirs).toEqual([]);
    });

    it('sends toOrigin events to one connection only', async () => {
      const other = harness.connect({ windowId: 'w2' });
      await Promise.all([client.ready, other.ready]);
      const seen: string[] = [];
      client.on('job.progress', () => seen.push('client'));
      other.on('job.progress', () => seen.push('other'));
      const target = harness.server.connections().find((origin) => origin.windowId === 'w2');
      expect(target).toBeDefined();
      harness.server.toOrigin(target!, 'job.progress', { step: 9 });
      await vi.waitFor(() => expect(seen).toEqual(['other']));
    });

    it('refuses an event sent with the wrong routing', async () => {
      let error: unknown;
      try {
        harness.server.broadcast('job.progress' as never, { step: 1 } as never);
      } catch (caught) {
        error = caught;
      }
      expect(isSuiteError(error)).toBe(true);
      expect(error).toMatchObject({ code: 'INTERNAL' });
      expect((error as SuiteErrorException).message).toMatch(/origin-routed/);
      await expect(client.events.badRoute()).rejects.toMatchObject({ code: 'INTERNAL' });
    });

    it('stops calling a handler after unsubscribe', async () => {
      await client.ready;
      const seen: number[] = [];
      const off = client.on('tick.now', ({ n }) => seen.push(n));
      harness.server.broadcast('tick.now', { n: 1 });
      await vi.waitFor(() => expect(seen).toEqual([1]));
      off();
      harness.server.broadcast('tick.now', { n: 2 });
      await settle();
      expect(seen).toEqual([1]);
    });

    it('keeps calling other handlers when one throws', async () => {
      await client.ready;
      const seen: number[] = [];
      client.on('tick.now', () => {
        throw new Error('subscriber bug');
      });
      client.on('tick.now', ({ n }) => seen.push(n));
      harness.server.broadcast('tick.now', { n: 3 });
      await vi.waitFor(() => expect(seen).toEqual([3]));
    });

    it('delivers to two registrations of the same handler function, and each unsubscribe removes only its own', async () => {
      await client.ready;
      const seen: number[] = [];
      const handler = ({ n }: { n: number }): void => {
        seen.push(n);
      };
      const offA = client.on('tick.now', handler);
      const offB = client.on('tick.now', handler);
      harness.server.broadcast('tick.now', { n: 1 });
      await vi.waitFor(() => expect(seen).toEqual([1, 1]));
      offA();
      harness.server.broadcast('tick.now', { n: 2 });
      await vi.waitFor(() => expect(seen).toEqual([1, 1, 2]));
      offB();
      harness.server.broadcast('tick.now', { n: 3 });
      await settle();
      expect(seen).toEqual([1, 1, 2]);
    });
  });

  describe('ordering', () => {
    it('delivers events emitted before a response ahead of that response', async () => {
      const seen: string[] = [];
      client.on('job.progress', ({ step }) => seen.push(`event ${step}`));
      await client.events.emit({ count: 3 }).then(() => seen.push('response'));
      expect(seen).toEqual(['event 1', 'event 2', 'event 3', 'response']);
    });

    it('delivers requests to the server in the order they were made', async () => {
      const results = await Promise.all(Array.from({ length: 20 }, (_, a) => client.math.add({ a, b: 1 })));
      expect(results).toEqual(Array.from({ length: 20 }, (_, a) => a + 1));
      expect(harness.probe.arrivals).toEqual(Array.from({ length: 20 }, (_, a) => a));
    });
  });

  describe('handshake', () => {
    it('queues requests made before the handshake, then sends them', async () => {
      const [clientSide, serverSide] = harness.pair();
      const sent: RpcMessage['t'][] = [];
      const recording: RpcTransport = {
        ...clientSide,
        send: (message) => {
          sent.push(message.t);
          clientSide.send(message);
        },
      };
      const late = harness.newClient(recording);
      const result = late.math.add({ a: 4, b: 4 });
      await settle();
      expect(sent).toEqual(['hello']);
      harness.server.connect(serverSide);
      await expect(result).resolves.toBe(8);
      expect(sent).toEqual(['hello', 'req']);
    });

    it('rejects `ready` and every call with CONTRACT_MISMATCH when the major versions differ', async () => {
      const stale = harness.connect({ contractVersion: '2.0.0' });
      const queued = stale.math.add({ a: 1 });
      await expect(stale.ready).rejects.toMatchObject({ code: 'CONTRACT_MISMATCH' });
      await expect(queued).rejects.toMatchObject({ code: 'CONTRACT_MISMATCH' });
      await expect(stale.math.add({ a: 1 })).rejects.toMatchObject({ code: 'CONTRACT_MISMATCH' });
    });

    it('accepts a different minor version', async () => {
      const newer = harness.connect({ contractVersion: '1.9.0' });
      await expect(newer.math.add({ a: 1, b: 2 })).resolves.toBe(3);
    });
  });

  describe('closing', () => {
    it('rejects pending and later calls with CORE_RESTARTED when the client closes', async () => {
      const pending = client.slow.wait({ ms: 10_000 });
      client.close();
      await expect(pending).rejects.toMatchObject({ code: 'CORE_RESTARTED', retryable: true });
      await expect(client.math.add({ a: 1 })).rejects.toMatchObject({ code: 'CORE_RESTARTED' });
    });

    it('rejects pending calls with CORE_RESTARTED when the server side goes away', async () => {
      const pending = client.slow.wait({ ms: 10_000 });
      await vi.waitFor(() => expect(harness.probe.signals).toHaveLength(1));
      harness.server.close();
      await expect(pending).rejects.toMatchObject({ code: 'CORE_RESTARTED' });
    });

    it('does not throw when transport.close() throws, and still settles pending calls', async () => {
      const [clientSide, serverSide] = harness.pair();
      harness.server.connect(serverSide);
      let closeCalled = false;
      const flaky: RpcTransport = {
        ...clientSide,
        close: () => {
          closeCalled = true;
          throw new Error('port already destroyed');
        },
      };
      const flakyClient = harness.newClient(flaky);
      await flakyClient.ready;
      const pending = flakyClient.slow.wait({ ms: 10_000 });
      expect(() => flakyClient.close()).not.toThrow();
      expect(closeCalled).toBe(true);
      await expect(pending).rejects.toMatchObject({ code: 'CORE_RESTARTED' });
    });
  });

  describe('transport failures (spec 04 §7: unknown errors stay off the port)', () => {
    it('rejects a call with a SuiteError when transport.send throws, and the client keeps working', async () => {
      const [clientSide, serverSide] = harness.pair();
      harness.server.connect(serverSide);
      let failNext = true;
      const flaky: RpcTransport = {
        ...clientSide,
        send: (message) => {
          if (failNext && message.t === 'req') {
            failNext = false;
            throw new Error('DataCloneError: hunter2-secret');
          }
          clientSide.send(message);
        },
      };
      const client = harness.newClient(flaky);
      await client.ready;
      const error: unknown = await client.math.add({ a: 1 }).catch((e: unknown) => e);
      expect(error).toMatchObject({ code: 'INVALID_INPUT' });
      expect(JSON.stringify(error)).not.toContain('hunter2-secret');
      await expect(client.math.add({ a: 2 })).resolves.toBe(2);
    });

    it('settles a queued request with a SuiteError when the handshake flush fails to send it, then flushes the rest', async () => {
      const [clientSide, serverSide] = harness.pair();
      let failNext = true;
      const flaky: RpcTransport = {
        ...clientSide,
        send: (message) => {
          if (failNext && message.t === 'req') {
            failNext = false;
            throw new Error('DataCloneError: queued send failure');
          }
          clientSide.send(message);
        },
      };
      const late = harness.newClient(flaky);
      const bad = late.math.add({ a: 1 });
      const good = late.math.add({ a: 2 });
      harness.server.connect(serverSide);
      await expect(bad).rejects.toMatchObject({ code: 'INVALID_INPUT' });
      await expect(good).resolves.toBe(2);
      await expect(late.ready).resolves.toBeUndefined();
    });

    it('rejects an aborted call with CANCELLED even when sending the cancel notice throws', async () => {
      const [clientSide, serverSide] = harness.pair();
      harness.server.connect(serverSide);
      const flaky: RpcTransport = {
        ...clientSide,
        send: (message) => {
          if (message.t === 'cancel') throw new Error('DataCloneError: port is gone');
          clientSide.send(message);
        },
      };
      const flakyClient = harness.newClient(flaky);
      await flakyClient.ready;
      const controller = new AbortController();
      const call = flakyClient.slow.wait({ ms: 10_000 }, { signal: controller.signal });
      await vi.waitFor(() => expect(harness.probe.signals.length).toBeGreaterThan(0));
      controller.abort();
      await expect(call).rejects.toMatchObject({ code: 'CANCELLED' });
    }, 2000);

    it('does not throw out of the constructor when the hello send fails, and settles calls instead of hanging', async () => {
      const [clientSide] = harness.pair();
      const flaky: RpcTransport = {
        ...clientSide,
        send: (message) => {
          if (message.t === 'hello') throw new Error('DataCloneError: no port yet');
          clientSide.send(message);
        },
      };
      let flakyClient!: TestClient;
      expect(() => {
        flakyClient = harness.newClient(flaky);
      }).not.toThrow();
      await expect(flakyClient.ready).rejects.toMatchObject({ code: 'CORE_RESTARTED' });
      await expect(flakyClient.math.add({ a: 1 })).rejects.toMatchObject({ code: 'CORE_RESTARTED' });
    }, 2000);
  });
});

describe('result validation (spec 02 §4.5: tests only)', () => {
  it('turns an invalid result into INTERNAL on the server', async () => {
    const harness = createHarness('in-memory pair', { validateResults: true });
    try {
      const client = harness.connect();
      await expect(client.bad.result()).rejects.toMatchObject({
        code: 'INTERNAL',
        message: 'Invalid result from bad.result',
      });
    } finally {
      harness.dispose();
    }
  });

  it('turns an invalid result into INTERNAL on the client', async () => {
    const harness = createHarness('in-memory pair');
    try {
      const client = harness.connect({ validateResults: true });
      await expect(client.bad.result()).rejects.toMatchObject({ code: 'INTERNAL' });
      await expect(client.math.add({ a: 1 })).resolves.toBe(1);
    } finally {
      harness.dispose();
    }
  });

  it('uses a custom toError mapping', async () => {
    const harness = createHarness('in-memory pair', {
      toError: () => ({ code: 'IO_ERROR', message: 'Disk full', retryable: true }),
    });
    try {
      await expect(harness.connect().math.crash()).rejects.toMatchObject({
        code: 'IO_ERROR',
        retryable: true,
      });
    } finally {
      harness.dispose();
    }
  });
});

describe('client prototype safety (matches server.test.ts’s Object.prototype pollution guard)', () => {
  it('round-trips a method literally named "toString" instead of resolving it from Object.prototype', async () => {
    const [clientSide, serverSide] = createMemoryPair();
    const methods = { toString: method(NoParams, z.string(), 'test') } as const;
    const server = createRpcServer({
      methods,
      events: {},
      contractVersion: '1.0.0',
      handlers: { toString: () => 'ok' },
      validateResults: true,
    });
    server.connect(serverSide);
    const client = createRpcClient({
      transport: clientSide,
      methods,
      events: {},
      contractVersion: '1.0.0',
      validateResults: true,
    });
    try {
      await client.ready;
      const loose = client as unknown as { toString: () => Promise<string> };
      await expect(loose.toString()).resolves.toBe('ok');
    } finally {
      client.close();
      server.close();
    }
  });
});
