import net from 'node:net';
import path from 'node:path';

import { createCoreClient, createMemoryPair } from '@suite/rpc';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { savedGrantsOf } from '#core/files';
import { silentLogger } from '#core/server/logger';
import { startCore, type CoreHandle } from '#core/start';
import { createMemoryStore } from '#core/store/memory';
import { fakeMain } from '../runtime/fakes';
import { clock, connection, id, machine, sharedFolder, tempDir } from './harness';

// WP 5.20 Review focus 3 (PR 6 owns it, review of #515): a synced host change to a connection that sends a password
// is held, and until the user applies it, opening the connection reaches only the old host; after Apply, the new one.
// Every socket the core opens is recorded at net.Socket.prototype.connect.

const OLD_HOST = '127.0.0.1';
const NEW_HOST = 'localhost';
// Nothing listens there: each attempt is refused at once, after its socket was opened.
const PORT = 1;

const handles: CoreHandle[] = [];
afterEach(() => {
  for (const handle of handles.splice(0)) handle.close();
  vi.restoreAllMocks();
});

/** The hosts every socket opened since it was called tried to reach. */
function recordSockets(): string[] {
  const hosts: string[] = [];
  const original = Reflect.get(net.Socket.prototype, 'connect') as (...args: unknown[]) => net.Socket;
  vi.spyOn(net.Socket.prototype, 'connect').mockImplementation(function (
    this: net.Socket,
    ...args: unknown[]
  ) {
    const [first, second] = args;
    if (typeof first === 'object' && first !== null) hosts.push(String((first as { host?: unknown }).host));
    else if (typeof second === 'string') hosts.push(second);
    return original.apply(this, args);
  });
  return hosts;
}

describe('a held host change', () => {
  it('opens no socket to the new host before Apply, and reaches it after', async () => {
    const dataDir = tempDir();
    const store = createMemoryStore();
    const core = startCore({
      parentPort: null,
      paths: { dataDir, tempDir: path.join(dataDir, 'tmp'), logsDir: path.join(dataDir, 'logs') },
      store,
      logger: silentLogger,
      main: fakeMain().main,
    });
    handles.push(core);
    const [port, server] = createMemoryPair();
    core.connect(server);
    const client = createCoreClient(port, { windowId: 'w1', validateResults: true });

    store.connections.save(connection(id(1), { host: OLD_HOST, port: PORT, user: 'me' }));
    store.secrets.set(id(1), 'dbPassword', { ciphertext: 'enc:the password', backend: 'test' });
    const root = sharedFolder();
    await savedGrantsOf(core.services).grant('sync', [root.path]);
    await client.sync.configure({
      target: { kind: 'folder', path: root.path },
      scopes: ['connections'],
      secrets: 'exclude',
    });
    await client.sync.now();

    // The other computer moves the connection to another host, a minute after this computer's export. The core runs on
    // the real clock and the other computer on the harness's: left at its fixed start, the other's edit would predate
    // the base this computer wrote, and the engine would take it for a stale file put back (a conflict, not a hold).
    clock.now = new Date();
    clock.tick();
    const other = machine('other', root);
    await other.run();
    other.store.connections.save({ ...other.store.connections.get(id(1))!, host: NEW_HOST });
    await other.run();

    const held = await client.sync.now();
    expect(held.items).toEqual({ conflicts: 0, held: 1 });
    const [item] = (await client.sync.items()).items;
    expect(item).toMatchObject({ type: 'held', reasons: ['endpointWithSecret'] });
    expect(store.connections.get(id(1))?.host).toBe(OLD_HOST);

    const hosts = recordSockets();
    await client.connections.open({ id: id(1) }).catch(() => undefined);
    expect(hosts).toContain(OLD_HOST);
    expect(hosts).not.toContain(NEW_HOST);

    await client.sync.resolve({ itemIds: [item!.id], keep: 'remote' });
    expect(store.connections.get(id(1))?.host).toBe(NEW_HOST);
    hosts.length = 0;
    await client.connections.open({ id: id(1) }).catch(() => undefined);
    expect(hosts).toContain(NEW_HOST);
  });
});
