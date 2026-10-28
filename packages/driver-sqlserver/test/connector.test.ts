import { EventEmitter } from 'node:events';
import type { Socket } from 'node:net';

import { suiteError } from '@suite/contracts';
import { describe, expect, it, vi } from 'vitest';

import { connectionConfig } from '../src/connect';
import { makeConnector } from '../src/connector';
import { params } from './support';

// WP 5.3 plan §2.3: every socket tedious uses comes from the core's egress gate, an Azure redirect's included.

class FakeSocket extends EventEmitter {
  readonly connects: [number, string][] = [];
  destroyed = false;
  connect(port: number, host: string): this {
    this.connects.push([port, host]);
    return this;
  }
  destroy(): this {
    this.destroyed = true;
    return this;
  }
}

const lookup = () => undefined;

describe('makeConnector', () => {
  it("connects the gate's socket to the host and port tedious asks for, a redirect's too", async () => {
    const sockets: FakeSocket[] = [];
    const connector = makeConnector(() => {
      const socket = new FakeSocket();
      sockets.push(socket);
      queueMicrotask(() => socket.emit('connect'));
      return socket as unknown as Socket;
    });
    const signal = new AbortController().signal;
    expect(await connector({ host: 'db.example.test', port: 1433 }, lookup, signal)).toBe(sockets[0]);
    await connector({ host: 'cr4.westeurope1-a.control.database.windows.net', port: 11002 }, lookup, signal);
    expect(sockets.map((socket) => socket.connects)).toEqual([
      [[1433, 'db.example.test']],
      [[11002, 'cr4.westeurope1-a.control.database.windows.net']],
    ]);
  });

  it("rejects with the gate's refusal, and destroys the socket", async () => {
    const socket = new FakeSocket();
    const denied = suiteError('EGRESS_DENIED', 'Not allowed');
    const connector = makeConnector(() => {
      queueMicrotask(() => socket.emit('error', denied));
      return socket as unknown as Socket;
    });
    await expect(connector({ host: 'h', port: 1 }, lookup, new AbortController().signal)).rejects.toBe(
      denied,
    );
    expect(socket.destroyed).toBe(true);
  });

  it('destroys the socket and rejects when the connect is aborted', async () => {
    const socket = new FakeSocket();
    const controller = new AbortController();
    const connecting = makeConnector(() => socket as unknown as Socket)(
      { host: 'h', port: 1 },
      lookup,
      controller.signal,
    );
    controller.abort(new Error('timed out'));
    await expect(connecting).rejects.toThrow('timed out');
    expect(socket.destroyed).toBe(true);
    expect(socket.listenerCount('connect')).toBe(0);
  });

  it('opens nothing once aborted', async () => {
    const factory = vi.fn(() => new FakeSocket() as unknown as Socket);
    const controller = new AbortController();
    controller.abort(new Error('closed'));
    await expect(makeConnector(factory)({ host: 'h', port: 1 }, lookup, controller.signal)).rejects.toThrow(
      'closed',
    );
    expect(factory).not.toHaveBeenCalled();
  });
});

describe('connectionConfig: sockets', () => {
  it("hands tedious the gate's connector when the core sets a socket factory", () => {
    const socketFactory = () => new FakeSocket() as unknown as Socket;
    expect(connectionConfig(params({ socketFactory })).options?.connector).toBeTypeOf('function');
  });

  it('lets tedious open its own socket for external tools, which set none', () => {
    expect(connectionConfig(params()).options?.connector).toBeUndefined();
  });
});
