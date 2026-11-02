import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { createCoreClient, createMemoryPair, type ElectronPortLike, type RpcTransport } from '@suite/rpc';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  createMemoryStore,
  pendingHandlers,
  silentLogger,
  startCore,
  type CoreHandle,
  type ParentPortLike,
} from '../src';
import { pathGrantsOf, savedGrantsOf } from '#core/files';
import { SEED_WAIT_MS } from '#core/start';
import { connection } from './store/fixtures';

// Spies over the real file system, so one test can make a saved path's folder hang as a dead mount does.
vi.mock('node:fs/promises', async (original) =>
  (await import('./files/fs-guard')).guardedFs(await original()),
);

const paths = { dataDir: '/nowhere/data', tempDir: '/nowhere/tmp', logsDir: '/nowhere/logs' };
const handles: CoreHandle[] = [];
afterEach(() => {
  for (const handle of handles.splice(0)) handle.close();
});

function start(parentPort: ParentPortLike | null = null): CoreHandle {
  // A memory store: these paths don't exist, and the real store opens <dataDir>/suite.db.
  const handle = startCore({
    parentPort,
    paths,
    store: createMemoryStore(),
    logger: silentLogger,
    validateResults: true,
  });
  handles.push(handle);
  return handle;
}

function connectedClient(core: CoreHandle) {
  return connectWindow(core).client;
}

function connectWindow(core: CoreHandle) {
  const [client, server] = createMemoryPair();
  const origin = core.connect(server);
  return { client: createCoreClient(client, { windowId: 'w1', validateResults: true }), origin };
}

/** An Electron MessagePortMain stand-in over one end of a memory pair. */
function electronPort(transport: RpcTransport): ElectronPortLike {
  const offs = new Map<unknown, () => void>();
  const port = {
    postMessage: (message: unknown) => transport.send(message as never),
    on(event: string, listener: (event?: { data: unknown }) => void) {
      const off =
        event === 'message'
          ? transport.onMessage((data) => listener({ data }))
          : (transport.onClose?.(() => listener()) ?? (() => undefined));
      offs.set(listener, off);
      return port;
    },
    off(_event: string, listener: unknown) {
      offs.get(listener)?.();
      offs.delete(listener);
      return port;
    },
    close: () => transport.close(),
  };
  return port as ElectronPortLike;
}

describe('startCore', () => {
  it('folds protection.confirmTags into safety.ladder before it serves (suite principles §4.2)', async () => {
    const store = createMemoryStore();
    store.settings.set('protection.confirmTags', ['development']);
    const handle = startCore({ parentPort: null, paths, store, logger: silentLogger });
    handles.push(handle);
    const settings = await connectedClient(handle).settings.get();
    expect(settings['safety.ladder'].development).toMatchObject({ execute: 'confirm', deploy: 'confirm' });
  });

  it('answers drivers.list with the nine built-in engines', async () => {
    const core = connectedClient(start());
    const drivers = await core.drivers.list();
    expect(drivers.map((d) => d.engine)).toEqual([
      'clickhouse',
      'cockroachdb',
      'duckdb',
      'libsql',
      'mysql',
      'mariadb',
      'postgres',
      'redshift',
      'sqlite',
      'sqlserver',
    ]);
  });

  // Every catalog method has a handler since WP 2.5, so the stub is checked directly.
  it('answers stubbed methods with UNSUPPORTED naming the owning WP', async () => {
    const stub = pendingHandlers('2.5', ['jobs.list'])['jobs.list'] as () => Promise<never>;
    await expect(stub()).rejects.toMatchObject({
      code: 'UNSUPPORTED',
      message: 'jobs.list is not implemented yet (WP 2.5)',
    });
  });

  it('validates params before any handler runs', async () => {
    const core = connectedClient(start());
    await expect(core.connections.get({} as never)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('serves windows whose ports arrive over the parent port', async () => {
    const listeners = new Set<(event: { data: unknown; ports: ElectronPortLike[] }) => void>();
    const parent: ParentPortLike = {
      postMessage: () => undefined,
      on: (_event, listener) => listeners.add(listener),
      off: (_event, listener) => listeners.delete(listener),
    };
    start(parent);
    const [client, server] = createMemoryPair();
    for (const listener of listeners) {
      listener({ data: { type: 'something-else' }, ports: [] });
      listener({ data: { type: 'window-port', windowId: 'w7' }, ports: [electronPort(server)] });
    }
    const core = createCoreClient(client, { windowId: 'w7' });
    expect((await core.drivers.list()).length).toBe(10);
  });

  it('records the files main grants over the parent port, of each kind, and answers once it has (ROB-89, ROB-99)', async () => {
    const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'start-grants-')));
    try {
      const at = (name: string) => path.join(dir, name);
      for (const name of ['chosen.sql', 'other.sql', 'people.csv', 'other.csv'])
        writeFileSync(at(name), 'id\n1\n');
      mkdirSync(at('exports'));
      const listeners = new Set<(event: { data: unknown; ports: ElectronPortLike[] }) => void>();
      // The parent port also carries the core's main.* client; only the grant answers count here.
      const answers: unknown[] = [];
      let answered: () => void = () => undefined;
      const parent: ParentPortLike = {
        postMessage: (message) => {
          if ((message as { type?: unknown }).type !== 'file-grant-result') return;
          answers.push(message);
          if (answers.length === 4) answered();
        },
        on: (_event, listener) => listeners.add(listener),
        off: (_event, listener) => listeners.delete(listener),
      };
      const core = start(parent);
      const client = connectedClient(core);
      // A renderer can't grant: the same messages over its window port are not RPC requests, and change nothing.
      const [raw, server] = createMemoryPair();
      core.connect(server);
      raw.send({ type: 'file-grant', id: 1, access: 'sql', paths: [at('other.sql')] } as never);
      raw.send({ type: 'file-grant', id: 2, access: 'read', paths: [at('other.csv')] } as never);
      const answer = new Promise<void>((resolve) => (answered = resolve));
      const post = (data: unknown) => {
        for (const listener of listeners) listener({ data, ports: [] });
      };
      post({ type: 'file-grant', id: 'bad', access: 'sql', paths: [at('other.sql')] });
      post({ type: 'file-grant', id: 3, access: 'everything', paths: [at('other.csv')] });
      post({ type: 'file-grant', id: 4, paths: [at('other.csv')] });
      post({ type: 'file-grant', id: 7, access: 'sql', paths: [at('chosen.sql')] });
      post({ type: 'file-grant', id: 8, access: 'read', paths: [at('people.csv')] });
      post({ type: 'file-grant', id: 9, access: 'write', paths: [at('out.csv')] });
      post({ type: 'file-grant', id: 10, access: 'folder', paths: [at('exports')] });
      await answer;
      const ids = answers.map((message) => (message as { id: number }).id).sort((a, b) => a - b);
      expect(ids).toEqual([7, 8, 9, 10]);
      expect(answers).toContainEqual({ type: 'file-grant-result', id: 7 });
      const notChosen = { code: 'INVALID_INPUT', data: { reason: 'notChosen' } };
      await expect(client.sqlFiles.read({ path: at('chosen.sql') })).resolves.toMatchObject({
        text: 'id\n1\n',
      });
      await expect(client.sqlFiles.read({ path: at('other.sql') })).rejects.toMatchObject(notChosen);
      // An SQL file grant is for sqlFiles only, and a read grant for the transfer methods only.
      await expect(
        client.transfer.csvPreview({ filePath: at('chosen.sql'), targetEngine: 'sqlite' }),
      ).rejects.toMatchObject(notChosen);
      await expect(client.sqlFiles.read({ path: at('people.csv') })).rejects.toMatchObject(notChosen);
      await expect(
        client.transfer.csvPreview({ filePath: at('people.csv'), targetEngine: 'sqlite' }),
      ).resolves.toMatchObject({
        columns: ['id'],
      });
      await expect(
        client.transfer.csvPreview({ filePath: at('other.csv'), targetEngine: 'sqlite' }),
      ).rejects.toMatchObject(notChosen);
      const grants = pathGrantsOf(core.services);
      await expect(grants.require(at('out.csv'), 'write')).resolves.toBe(at('out.csv'));
      await expect(grants.require(at('exports'), 'folder')).resolves.toBe(at('exports'));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // WP 5.2 PR 5: main grants a .suitedriver file picked to install; the path grants keep it for an hour, as `plugin`.
  it('a plugin file-grant message reaches the path grants as plugin', async () => {
    const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'start-plugin-grant-')));
    try {
      const file = path.join(dir, 'csv.suitedriver');
      writeFileSync(file, 'PK');
      const listeners = new Set<(event: { data: unknown; ports: ElectronPortLike[] }) => void>();
      let answered: () => void = () => undefined;
      const answer = new Promise<void>((resolve) => (answered = resolve));
      const core = start({
        postMessage: (message) => {
          if ((message as { type?: unknown }).type === 'file-grant-result') answered();
        },
        on: (_event, listener) => listeners.add(listener),
        off: (_event, listener) => listeners.delete(listener),
      });
      for (const listener of listeners)
        listener({ data: { type: 'file-grant', id: 1, access: 'plugin', paths: [file] }, ports: [] });
      await answer;
      const grants = pathGrantsOf(core.services);
      await expect(grants.require(file, 'plugin')).resolves.toBe(file);
      await expect(grants.require(file, 'read')).rejects.toMatchObject({ data: { reason: 'notChosen' } });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a database or sync file-grant message reaches the saved grants (ROB-121, WP 5.20)', async () => {
    const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'start-saved-grants-')));
    try {
      const at = (name: string) => path.join(dir, name);
      for (const name of ['app.sqlite', 'id_work', 'people.csv']) writeFileSync(at(name), '');
      mkdirSync(at('shop'));
      mkdirSync(at('Sync'));
      const listeners = new Set<(event: { data: unknown; ports: ElectronPortLike[] }) => void>();
      const answers: number[] = [];
      let answered: () => void = () => undefined;
      const parent: ParentPortLike = {
        postMessage: (message) => {
          if ((message as { type?: unknown }).type !== 'file-grant-result') return;
          answers.push((message as { id: number }).id);
          if (answers.length === 5) answered();
        },
        on: (_event, listener) => listeners.add(listener),
        off: (_event, listener) => listeners.delete(listener),
      };
      const core = start(parent);
      const answer = new Promise<void>((resolve) => (answered = resolve));
      const post = (data: unknown) => {
        for (const listener of listeners) listener({ data, ports: [] });
      };
      post({ type: 'file-grant', id: 1, access: 'database', paths: [at('app.sqlite')] });
      post({ type: 'file-grant', id: 2, access: 'key', paths: [at('id_work')] });
      post({ type: 'file-grant', id: 3, access: 'project', paths: [at('shop')] });
      post({ type: 'file-grant', id: 4, access: 'import', paths: [at('people.csv')] });
      // WP 5.20 PR 6: the sync folder from the directory dialog.
      post({ type: 'file-grant', id: 5, access: 'sync', paths: [at('Sync')] });
      await answer;
      expect(answers.sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5]);
      const saved = savedGrantsOf(core.services);
      await expect(saved.require('database', at('app.sqlite'))).resolves.toBe(at('app.sqlite'));
      await expect(saved.require('key', at('id_work'))).resolves.toBe(at('id_work'));
      await expect(saved.require('project', at('shop'))).resolves.toBe(at('shop'));
      await expect(saved.require('sync', at('Sync'))).resolves.toBe(at('Sync'));
      await expect(saved.require('project', at('Sync'))).rejects.toMatchObject({
        data: { reason: 'notChosen' },
      });
      // Each kind for its own use only, and none of them a transfer grant.
      const notChosen = { code: 'INVALID_INPUT', data: { reason: 'notChosen' } };
      await expect(saved.require('key', at('app.sqlite'))).rejects.toMatchObject(notChosen);
      await expect(pathGrantsOf(core.services).require(at('app.sqlite'), 'read')).rejects.toMatchObject(
        notChosen,
      );
      await expect(pathGrantsOf(core.services).require(at('people.csv'), 'import')).resolves.toBe(
        at('people.csv'),
      );
      await expect(pathGrantsOf(core.services).require(at('people.csv'), 'read')).rejects.toMatchObject(
        notChosen,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('start seeds before serving the first call (ROB-121)', async () => {
    const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'start-seed-')));
    try {
      const file = path.join(dir, 'app.sqlite');
      writeFileSync(file, '');
      const store = createMemoryStore();
      store.connections.save(connection('c1', { engine: 'sqlite', file }));
      const handle = startCore({ parentPort: null, paths, store, logger: silentLogger });
      handles.push(handle);
      // What the store held when the first call was served.
      const seen: string[][] = [];
      const get = store.settings.get.bind(store.settings);
      store.settings.get = () => {
        seen.push(store.savedPathGrants.all().map((grant) => `${grant.kind} ${grant.path}`));
        return get();
      };
      await connectedClient(handle).settings.get();
      expect(seen[0]).toEqual([`database ${file}`]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('serves calls after SEED_WAIT_MS while a saved path on a hung mount holds the seed up (ROB-121)', async () => {
    const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'start-hung-')));
    const hung = path.join(dir, 'mount');
    const lstat = vi.mocked(fsPromises.lstat);
    const spied = lstat.getMockImplementation()!;
    lstat.mockImplementation(((file: unknown, ...rest: unknown[]) =>
      String(file).startsWith(hung)
        ? new Promise(() => undefined)
        : (spied as (...args: unknown[]) => unknown)(file, ...rest)) as typeof spied);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const store = createMemoryStore();
      store.connections.save(connection('c1', { engine: 'sqlite', file: path.join(hung, 'app.sqlite') }));
      // A grant nothing holds, chosen long ago: the sweep drops it, but only once the seed is done.
      store.savedPathGrants.put({
        kind: 'key',
        path: '/keys/old',
        chosen: '/keys/old',
        folderId: null,
        chosenAt: '2026-01-01T00:00:00.000Z',
      });
      const handle = startCore({ parentPort: null, paths, store, logger: silentLogger });
      handles.push(handle);
      let answered = false;
      const call = connectedClient(handle)
        .drivers.list()
        .then(() => (answered = true));
      await vi.advanceTimersByTimeAsync(SEED_WAIT_MS - 1);
      expect(answered).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await call;
      expect(answered).toBe(true);
      // The seed carries on: its list keeps the path until it is granted, and the sweep waits for it.
      expect(store.savedPathGrants.pendingSeed()).toEqual([
        { kind: 'database', path: path.join(hung, 'app.sqlite') },
      ]);
      expect(store.savedPathGrants.all().map((grant) => grant.path)).toEqual(['/keys/old']);
    } finally {
      vi.useRealTimers();
      lstat.mockImplementation(spied);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // The security review of #115: a call served while the seed still runs could save a path for the seed to grant.
  it('start fixes the seed list before it serves a call, also while the seed hangs (ROB-121)', async () => {
    const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'start-snapshot-')));
    const hung = path.join(dir, 'mount');
    const lstat = vi.mocked(fsPromises.lstat);
    const spied = lstat.getMockImplementation()!;
    lstat.mockImplementation(((file: unknown, ...rest: unknown[]) =>
      String(file).startsWith(hung)
        ? new Promise(() => undefined)
        : (spied as (...args: unknown[]) => unknown)(file, ...rest)) as typeof spied);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const planted = path.join(dir, 'planted.sqlite');
      writeFileSync(planted, '');
      const store = createMemoryStore();
      const held = { kind: 'database', path: path.join(hung, 'app.sqlite') };
      store.connections.save(connection('c1', { engine: 'sqlite', file: held.path }));
      const snapshot = vi.spyOn(store.savedPathGrants, 'snapshotSeed');
      const handle = startCore({ parentPort: null, paths, store, logger: silentLogger });
      handles.push(handle);
      // Taken while the core starts, before any window can connect.
      expect(snapshot).toHaveBeenCalledOnce();
      expect(snapshot.mock.results[0]?.value).toBe(true);
      // What the seed's list held when the first call was served.
      const seen: unknown[] = [];
      const get = store.settings.get.bind(store.settings);
      store.settings.get = () => {
        seen.push(store.savedPathGrants.pendingSeed());
        // As a compromised renderer's connections.save would.
        store.connections.save(connection('c2', { engine: 'sqlite', file: planted }));
        return get();
      };
      const call = connectedClient(handle).settings.get();
      await vi.advanceTimersByTimeAsync(SEED_WAIT_MS);
      await call;
      expect(seen[0]).toEqual([held]);
      expect(store.savedPathGrants.pendingSeed()).toEqual([held]);
      await expect(savedGrantsOf(handle.services).require('database', planted)).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        data: { reason: 'notChosen' },
      });
    } finally {
      vi.useRealTimers();
      lstat.mockImplementation(spied);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('start sweeps only once the seed has nothing left to retry (ROB-121)', async () => {
    const startWith = async (list: { kind: 'key'; path: string }[]) => {
      const store = createMemoryStore();
      // A grant nothing holds, chosen long ago: the sweep drops it.
      store.savedPathGrants.put({
        kind: 'key',
        path: '/keys/old',
        chosen: '/keys/old',
        folderId: null,
        chosenAt: '2026-01-01T00:00:00.000Z',
      });
      // Each path stays on the seed's list, as one whose grant failed does.
      store.savedPathGrants.snapshotSeed(list);
      store.savedPathGrants.removePendingSeed = () => undefined;
      const handle = startCore({ parentPort: null, paths, store, logger: silentLogger });
      handles.push(handle);
      await connectedClient(handle).drivers.list();
      return store.savedPathGrants.all().map((grant) => grant.path);
    };
    expect(await startWith([{ kind: 'key', path: 'relative.pem' }])).toEqual(['/keys/old']);
    expect(await startWith([])).toEqual([]);
  });

  it('routes broadcast events to every window and origin events to one', async () => {
    const handle = start();
    const a = connectWindow(handle);
    const b = connectWindow(handle);
    await Promise.all([a.client.ready, b.client.ready]);
    const seen: string[] = [];
    a.client.on('schema.invalidated', () => seen.push('a:broadcast'));
    b.client.on('schema.invalidated', () => seen.push('b:broadcast'));
    a.client.on('prompt.cancelled', () => seen.push('a:origin'));
    b.client.on('prompt.cancelled', () => seen.push('b:origin'));
    handle.services.events.broadcast('schema.invalidated', {
      connectionId: 'c',
      database: null,
      schema: null,
      ref: null,
    });
    handle.services.events.toOrigin(b.origin, 'prompt.cancelled', { promptId: 'p1' });
    // A response sent after the events arrives after them (spec 02 §4.3), so one round trip each flushes them.
    await a.client.drivers.list();
    await b.client.drivers.list();
    expect(seen.sort()).toEqual(['a:broadcast', 'b:broadcast', 'b:origin']);
  });

  it('fails pending calls with CORE_RESTARTED when the core closes', async () => {
    const handle = start();
    const core = connectedClient(handle);
    await core.ready;
    handle.close();
    await expect(core.drivers.list()).rejects.toMatchObject({ code: 'CORE_RESTARTED' });
  });

  it('wires stub services that fail with UNSUPPORTED, and a working memory store', async () => {
    const { services } = start();
    // WP 1.6: connections and the safety gate are real now; an unknown connection is NOT_FOUND.
    await expect(services.connections.open('c', { id: 'x', windowId: null })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(() => services.safety.effectiveLevel('c')).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
    expect(services.jobs.list()).toEqual([]);
    expect(services.store.settings.get()['grid.nullText']).toBe('NULL');
    await expect(services.main.main.secrets.status()).rejects.toMatchObject({ code: 'UNSUPPORTED' });
  });
});
