import { Socket } from 'node:net';

import { afterEach, beforeEach, expect, it, vi, type MockInstance } from 'vitest';

import type { DriverSession } from '../types';
import { run, toNumber, type SuiteContext } from './context';
import { expectCancelWithinOneSecond } from './session-groups';

// The socketFactory group (suite principles §3.2): with ConnectParams.socketFactory set, every TCP connection the
// driver makes comes from the factory. The group hands the driver a counting factory and watches
// net.Socket.prototype.connect, so a socket the driver opened itself (a cancel request, an auxiliary session)
// shows up as a stray connect.

interface Watch {
  /** How many sockets the factory has handed out. */
  calls(): number;
  socketFactory(): Socket;
  /** Connects made on sockets that didn't come from the factory. */
  stray(): number;
}

export function socketFactoryGroup(ctx: SuiteContext): void {
  const enabled = ctx.options.socketFactory === true;
  let connectSpy: MockInstance<Socket['connect']> | null = null;
  let watch!: Watch;

  beforeEach(() => {
    if (!enabled) return;
    const made = new WeakSet<Socket>();
    let calls = 0;
    const spy = vi.spyOn(Socket.prototype, 'connect');
    connectSpy = spy;
    watch = {
      calls: () => calls,
      socketFactory() {
        calls++;
        const socket = new Socket();
        made.add(socket);
        return socket;
      },
      stray: () =>
        spy.mock.contexts.filter((socket) => !(socket instanceof Socket && made.has(socket))).length,
    };
  });

  afterEach(() => {
    connectSpy?.mockRestore();
    connectSpy = null;
  });

  const connect = (): Promise<DriverSession> => ctx.connect({ socketFactory: () => watch.socketFactory() });

  it.skipIf(!enabled)('opens a session through the factory, and the session works', async () => {
    const session = await connect();
    expect(watch.calls()).toBeGreaterThanOrEqual(1);
    const { rows } = await run(session, 'SELECT 1');
    expect(toNumber(rows[0]?.[0])).toBe(1);
    expect(watch.stray()).toBe(0);
  });

  it.skipIf(!enabled)('cancels through an auxiliary session made by the factory', async () => {
    const session = await connect();
    const opened = watch.calls();
    await expectCancelWithinOneSecond(ctx, session, connect);
    expect(watch.calls()).toBeGreaterThan(opened);
    expect(watch.stray()).toBe(0);
  });

  it.skipIf(!enabled)('opens no socket of its own when an execute is aborted', async () => {
    const session = await connect();
    const controller = new AbortController();
    const running = session
      .execute(ctx.fixture.sleepSql(2), {
        signal: controller.signal,
        batchSize: 1,
        onColumns: () => undefined,
        onRows: () => Promise.resolve(),
      })
      .then(
        () => null,
        (error: unknown) => error,
      );
    await new Promise((resolve) => setTimeout(resolve, 300));
    controller.abort();
    expect(await running).toMatchObject({ code: 'CANCELLED' });
    expect(watch.stray()).toBe(0);
  });
}
