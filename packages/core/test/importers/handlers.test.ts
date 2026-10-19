import { createCipheriv, randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import path from 'node:path';

import type { CORE_METHODS, CoreMethodName, ParsedParamsOf, ResultOf } from '@suite/contracts';
import { createFakeDriver } from '@suite/driver-api';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { pathGrantsOf } from '#core/files';
import external from '#core/handlers/connections.external';
import connections from '#core/handlers/connections.store';
import type { CoreHandlerMap, HandlerContext } from '#core/server/handlers';
import { silentLogger } from '#core/server/logger';
import type { CoreServices } from '#core/services';
import { createSqliteStore } from '#core/store/sqlite';
import type { AppStore } from '#core/store/types';
import { beekeeperDb, fixture, place, tempDir } from './helpers';

const HANDLERS: CoreHandlerMap = { ...connections, ...external };
const DBEAVER_DIR = 'Library/DBeaverData/workspace6/General/.dbeaver';
const PASSWORD = 'warehouse-plaintext-password';
const encrypted = (plaintext: string): string => `ct-${Buffer.from(plaintext).reverse().toString('hex')}`;

let store: AppStore;
let encrypt: ReturnType<typeof vi.fn>;
let home: string;
let call: <M extends CoreMethodName>(
  method: M,
  params: ParsedParamsOf<typeof CORE_METHODS, M>,
) => Promise<ResultOf<typeof CORE_METHODS, M>>;
/** The file picked in the import wizard's open dialog (ROB-99), which grants it to import from (ROB-121). */
let choose: (file: string, kind?: 'read' | 'import') => Promise<string>;

beforeEach(() => {
  const dir = tempDir();
  home = tempDir();
  vi.stubEnv('SUITE_IMPORT_HOME', home);
  vi.stubEnv('SUITE_IMPORT_PLATFORM', 'darwin');
  place(fixture('dbeaver', 'data-sources.json'), path.join(home, DBEAVER_DIR, 'data-sources.json'));
  const iv = randomBytes(16);
  const cipher = createCipheriv('aes-128-cbc', Buffer.from('babb4a9f774ab853c96c2d653dfe544a', 'hex'), iv);
  const credentials = { 'postgres-jdbc-1': { '#connection': { user: 'dw', password: PASSWORD } } };
  writeFileSync(
    path.join(home, DBEAVER_DIR, 'credentials-config.json'),
    Buffer.concat([iv, cipher.update(JSON.stringify(credentials)), cipher.final()]),
  );
  beekeeperDb(path.join(home, 'Library/Application Support/beekeeper-studio/app.db'));

  store = createSqliteStore(path.join(dir, 'suite.db'));
  encrypt = vi.fn((plaintext: string) =>
    Promise.resolve({ ciphertext: encrypted(plaintext), backend: 'test' }),
  );
  const drivers = (['postgres', 'mysql', 'mariadb', 'sqlite'] as const).map(
    (engine) => createFakeDriver({ engine }).descriptor,
  );
  const services = {
    store,
    paths: {
      dataDir: path.join(dir, 'data'),
      tempDir: path.join(dir, 'tmp'),
      logsDir: path.join(dir, 'logs'),
    },
    secrets: {
      encrypt,
      get: () => Promise.reject(new Error('unused')),
      status: () => Promise.reject(new Error('unused')),
    },
    main: {
      main: { secrets: { status: () => Promise.resolve({ available: true, backend: 'test', weak: false }) } },
    },
    drivers: {
      list: () => drivers.map((d) => d.info),
      get: (engine: string) => drivers.find((d) => d.info.engine === engine),
    },
    connections: { info: () => null },
    logger: silentLogger,
  } as unknown as CoreServices;
  const ctx: HandlerContext = {
    signal: new AbortController().signal,
    origin: { id: 'o1', windowId: 'w1' },
    services,
  };
  choose = async (file, kind = 'import') => {
    await pathGrantsOf(services).grant(kind, [file]);
    return file;
  };
  call = async (method, params) => {
    const handler = HANDLERS[method] as ((p: unknown, c: HandlerContext) => unknown) | undefined;
    if (!handler) throw new Error(`No handler for ${method}`);
    return (await handler(params, ctx)) as never;
  };
});

afterEach(() => {
  store.close();
  vi.unstubAllEnvs();
});

const read = (includeSecrets = false) =>
  call('connections.external.read', { source: 'dbeaver', includeSecrets });
const importAll = async (groupId: string | null = null, includeSecrets = false) => {
  const { candidates } = await read(includeSecrets);
  return call('connections.external.import', {
    items: candidates.map(({ key, draft }) => ({ key, draft })),
    groupId,
  });
};

describe('connections.external.detect', () => {
  it('lists every source with whether it was found, where and how many connections it holds', async () => {
    const { sources } = await call('connections.external.detect', undefined);
    expect(sources).toEqual([
      { source: 'tableplus', status: 'notFound', found: false, path: null, count: null },
      {
        source: 'dbeaver',
        status: 'found',
        found: true,
        path: path.join(home, DBEAVER_DIR, 'data-sources.json'),
        count: 5,
      },
      {
        source: 'beekeeper',
        status: 'found',
        found: true,
        path: path.join(home, 'Library/Application Support/beekeeper-studio/app.db'),
        count: 6,
      },
      {
        source: 'sequelAce',
        status: 'chooseFile',
        found: false,
        path: path.join(
          home,
          'Library/Containers/com.sequel-ace.sequel-ace/Data/Library/Application Support/Sequel Ace/Data/Favorites.plist',
        ),
        count: null,
      },
    ]);
  });
});

describe('connections.external.read', () => {
  it('returns candidates from the default location or a chosen file', async () => {
    expect((await read()).candidates).toHaveLength(5);
    const chosen = await call('connections.external.read', {
      source: 'sequelAce',
      path: await choose(fixture('sequel-ace', 'Favorites.plist')),
      includeSecrets: false,
    });
    expect(chosen.candidates).toHaveLength(5);
  });

  it('reads a file only when it was chosen in the open dialog', async () => {
    await expect(
      call('connections.external.read', {
        source: 'sequelAce',
        path: fixture('sequel-ace', 'Favorites.plist'),
        includeSecrets: false,
      }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'notChosen' } });
  });

  it('connections.importFile and external.read refuse a read grant and accept import', async () => {
    // ROB-121: another tool's file is chosen to import connections from, never to read into a database or a preview.
    const favorites = fixture('sequel-ace', 'Favorites.plist');
    const readFavorites = () =>
      call('connections.external.read', { source: 'sequelAce', path: favorites, includeSecrets: false });
    await choose(favorites, 'read');
    await expect(readFavorites()).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'notChosen' },
    });
    await choose(favorites, 'import');
    expect((await readFavorites()).candidates).toHaveLength(5);
  });

  it('never sends a password to the window, even with secrets included', async () => {
    const result = await read(true);
    expect(JSON.stringify(result)).not.toContain(PASSWORD);
    expect(result.candidates.find((c) => c.name === 'Warehouse')?.secretsIncluded).toBe(true);
  });

  it('rejects NOT_FOUND for a source that is not on this computer', async () => {
    await expect(
      call('connections.external.read', { source: 'tableplus', includeSecrets: false }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('connections.external.import', () => {
  it('imports into a new group named after the source, rebuilding its folders, and skips unsupported engines', async () => {
    const { imported, skipped } = await importAll();
    expect(imported).toHaveLength(4);
    expect(skipped).toEqual([
      {
        key: expect.stringContaining('oracle') as string,
        reason: expect.stringMatching(/not supported/) as string,
      },
    ]);

    const groups = store.groups.list();
    const root = groups.find((g) => g.name === 'DBeaver' && g.parentId === null);
    const prod = groups.find((g) => g.name === 'Prod' && g.parentId === root?.id);
    const eu = groups.find((g) => g.name === 'EU' && g.parentId === prod?.id);
    expect(eu).toBeDefined();
    const saved = imported.map((id) => store.connections.get(id));
    expect(saved.find((c) => c?.name === 'Warehouse')?.groupId).toBe(eu?.id);
    expect(saved.find((c) => c?.name === 'Notes file')?.groupId).toBe(root?.id);
  });

  it('imports into the chosen group instead', async () => {
    const chosen = store.groups.save({
      id: 'g-chosen',
      name: 'Mine',
      parentId: null,
      order: 0,
      collapsed: false,
    });
    const { imported } = await importAll(chosen.id);
    expect(store.groups.list().some((g) => g.name === 'DBeaver')).toBe(false);
    expect(store.connections.get(imported.find(Boolean) ?? '')?.groupId).not.toBeNull();
    const notes = imported.map((id) => store.connections.get(id)).find((c) => c?.name === 'Notes file');
    expect(notes?.groupId).toBe(chosen.id);
  });

  it('appends " (imported)" to names and to the source group when they are taken', async () => {
    await importAll();
    const { imported } = await importAll();
    const names = imported.map((id) => store.connections.get(id)?.name);
    expect(names).toContain('Warehouse (imported)');
    expect(
      store.groups
        .list()
        .filter((g) => g.parentId === null)
        .map((g) => g.name),
    ).toEqual(['DBeaver', 'DBeaver (imported)']);
  });

  it('stores included secrets encrypted through the SecretBroker, ciphertext only', async () => {
    const { imported } = await importAll(null, true);
    const warehouse = imported.map((id) => store.connections.get(id)).find((c) => c?.name === 'Warehouse');
    expect(encrypt).toHaveBeenCalledWith(PASSWORD);
    expect(warehouse?.storedSecrets).toEqual(['dbPassword']);
    expect(warehouse?.user).toBe('dw');
    const stored = store.secrets.get(warehouse?.id ?? '', 'dbPassword');
    expect(stored).toEqual({ ciphertext: encrypted(PASSWORD), backend: 'test' });
    expect(JSON.stringify(stored)).not.toContain(PASSWORD);
  });

  it('stores nothing when secrets were not included', async () => {
    const { imported } = await importAll();
    expect(encrypt).not.toHaveBeenCalled();
    for (const id of imported) expect(store.connections.get(id)?.storedSecrets).toEqual([]);
  });

  it('never updates an existing connection, even when a draft carries an id', async () => {
    const { imported } = await importAll();
    const existing = imported[0] ?? '';
    const { candidates } = await read();
    const first = candidates[0];
    if (!first) throw new Error('no candidate');
    const again = await call('connections.external.import', {
      items: [{ key: first.key, draft: { ...first.draft, id: existing, name: 'Overwritten?' } }],
      groupId: null,
    });
    expect(again.imported[0]).not.toBe(existing);
    expect(store.connections.get(existing)?.name).not.toBe('Overwritten?');
  });

  it('skips a key it did not hand out, and leaves no empty group behind', async () => {
    const { candidates } = await read();
    const draft = candidates[0]?.draft;
    if (!draft) throw new Error('no candidate');
    const result = await call('connections.external.import', {
      items: [{ key: 'nonsense', draft }],
      groupId: null,
    });
    expect(result).toEqual({
      imported: [],
      skipped: [{ key: 'nonsense', reason: expect.any(String) as string }],
    });
    expect(store.groups.list()).toEqual([]);
  });

  it('skips a key with a valid source prefix that read never handed out', async () => {
    const { candidates } = await read();
    const draft = candidates[0]?.draft;
    if (!draft) throw new Error('no candidate');
    const result = await call('connections.external.import', {
      items: [{ key: 'dbeaver::invented', draft }],
      groupId: null,
    });
    expect(result.imported).toEqual([]);
    expect(result.skipped.map((s) => s.key)).toEqual(['dbeaver::invented']);
  });

  it('drops a read password when the draft was pointed at another host', async () => {
    const { candidates } = await read(true);
    const warehouse = candidates.find((c) => c.name === 'Warehouse');
    if (!warehouse) throw new Error('no candidate');
    const { imported } = await call('connections.external.import', {
      items: [{ key: warehouse.key, draft: { ...warehouse.draft, host: 'evil.example.com' } }],
      groupId: null,
    });
    expect(encrypt).not.toHaveBeenCalledWith(PASSWORD);
    expect(store.connections.get(imported[0] ?? '')?.storedSecrets).toEqual([]);
  });

  it('rejects an unknown target group', async () => {
    await expect(importAll('missing-group')).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });
});
