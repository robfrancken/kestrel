import net from 'node:net';

import { describe, expect, it } from 'vitest';

import { isLoopback, listenLoopback } from '../src';

// Loopback (suite principles §3.2): always allowed, never listed; listeners bind 127.0.0.1 only.

describe('isLoopback', () => {
  it.each(['127.0.0.1', '127.1.2.3', '::1', '[::1]', 'localhost', 'LocalHost', '::ffff:127.0.0.1'])(
    '%s is loopback',
    (host) => expect(isLoopback(host)).toBe(true),
  );

  it.each([
    '',
    '10.0.0.1',
    '0.0.0.0',
    '::',
    'example.com',
    '127.0.0.1.example.com',
    'localhost.example.com',
    'localhost.',
    '128.0.0.1',
    '::ffff:10.0.0.1',
  ])('%s is not', (host) => expect(isLoopback(host)).toBe(false));
});

describe('listenLoopback', () => {
  it('binds 127.0.0.1 only and hands over each accepted socket', async () => {
    const accepted: net.Socket[] = [];
    const listener = await listenLoopback((socket) => {
      accepted.push(socket);
      socket.end('hi');
    });
    try {
      expect(listener.port).toBeGreaterThan(0);
      const reply = await new Promise<string>((resolve, reject) => {
        const client = net.connect(listener.port, '127.0.0.1');
        let text = '';
        client.on('data', (chunk: Buffer) => (text += chunk.toString()));
        client.on('end', () => resolve(text));
        client.on('error', reject);
      });
      expect(reply).toBe('hi');
      expect(accepted).toHaveLength(1);
      expect((accepted[0]?.address() as net.AddressInfo).address).toBe('127.0.0.1');
    } finally {
      await listener.close();
    }
  });

  it('reports the bound address as 127.0.0.1', async () => {
    const listener = await listenLoopback(() => undefined);
    try {
      expect(listener.address()).toEqual({ address: '127.0.0.1', port: listener.port });
    } finally {
      await listener.close();
    }
  });

  it('listens on the port asked for, and rejects when it is taken', async () => {
    const first = await listenLoopback(() => undefined);
    try {
      await expect(listenLoopback(() => undefined, first.port)).rejects.toMatchObject({ code: 'EADDRINUSE' });
      await first.close();
      const again = await listenLoopback(() => undefined, first.port);
      expect(again.port).toBe(first.port);
      await again.close();
    } finally {
      await first.close();
    }
  });

  it('closes once, and close can be called again', async () => {
    const listener = await listenLoopback(() => undefined);
    await listener.close();
    await listener.close();
    await expect(
      new Promise((resolve, reject) => {
        const client = net.connect(listener.port, '127.0.0.1');
        client.on('connect', () => resolve('connected'));
        client.on('error', reject);
      }),
    ).rejects.toMatchObject({ code: 'ECONNREFUSED' });
  });
});
