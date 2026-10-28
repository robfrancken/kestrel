import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';

import {
  CONTRACT_VERSION,
  CORE_METHODS,
  defaultSettings,
  type ConnectionDraft,
  type CoreMethodName,
  type ParsedParamsOf,
  type PreConnectCommand,
} from '@suite/contracts';
import { createFakeDriver, type DriverDescriptor } from '@suite/driver-api';
import type { OpenSshKnownHost } from '@suite/ssh';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { pathGrantsOf } from '#core/files';
import app from '#core/handlers/app';
import connections from '#core/handlers/connections.store';
import groups from '#core/handlers/groups';
import history from '#core/handlers/history';
import knownHosts from '#core/handlers/knownHosts';
import { SETTINGS_FILE_MAX_BYTES } from '#core/importers/source-file';
import savedQueries from '#core/handlers/savedQueries';
import settings from '#core/handlers/settings';
import workspace from '#core/handlers/workspace';
import type { CoreHandlerMap, HandlerContext } from '#core/server/handlers';
import { silentLogger } from '#core/server/logger';
import type { CoreServices } from '#core/services';
import { createSqliteStore } from '#core/store/sqlite';
import type { AppStore } from '#core/store/types';
import { historyEntry } from './fixtures';

const openssh = vi.hoisted(() => ({ entries: [] as OpenSshKnownHost[] }));
vi.mock('@suite/ssh', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readOpenSshKnownHosts: () => Promise.resolve(openssh.entries),
}));

const HANDLERS: CoreHandlerMap = {
  ...app,
  ...connections,
  ...groups,
  ...history,
  ...knownHosts,
  ...savedQueries,
  ...settings,
  ...workspace,
};

const PASSWORD = 'hunter2-plaintext-password';
const PASSPHRASE = 'correct-horse-battery-passphrase';
/** A fake cipher whose output never contains the plaintext. */
const encrypted = (plaintext: string): string => `ct-${Buffer.from(plaintext).reverse().toString('hex')}`;

interface Harness {
  dir: string;
  store: AppStore;
  events: { event: string; payload: unknown }[];
  status: { available: boolean; backend: string; weak: boolean } | null;
  encrypt: ReturnType<typeof vi.fn>;
  call<M extends CoreMethodName>(method: M, params: ParsedParamsOf<typeof CORE_METHODS, M>): Promise<unknown>;
  /**
   * The file picked in the open (`read`), save (`write`) or import (`import`, ROB-121) dialog (ROB-99).
   */
  choose(kind: 'read' | 'write' | 'import', file: string): Promise<string>;
}

let h: Harness;
let drivers: DriverDescriptor[];

beforeEach(() => {
  const dir = mkdtempSync(path.join(tmpdir(), 'suite-handlers-'));
  const fake = createFakeDriver({ engine: 'postgres' }).descriptor;
  const files: DriverDescriptor = {
    ...createFakeDriver({ engine: 'sqlite' }).descriptor,
    info: {
      ...createFakeDriver({ engine: 'sqlite' }).descriptor.info,
      urlSchemes: ['sqlite'],
      fileExtensions: ['db'],
    },
    parseUrl: (url) => ({ draft: { engine: 'sqlite', file: url.replace(/^sqlite:\/\//, '') }, warnings: [] }),
  };
  drivers = [{ ...fake, info: { ...fake.info, urlSchemes: ['postgres', 'postgresql'] } }, files];
  const store = createSqliteStore(path.join(dir, 'suite.db'));
  const events: Harness['events'] = [];
  const encrypt = vi.fn((plaintext: string) =>
    Promise.resolve({ ciphertext: encrypted(plaintext), backend: 'test' }),
  );
  const harness = {
    dir,
    store,
    events,
    status: { available: true, backend: 'keychain', weak: false },
    encrypt,
  };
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
      main: {
        secrets: {
          status: () =>
            h.status ? Promise.resolve(h.status) : Promise.reject(new Error('main is not attached')),
        },
      },
    },
    drivers: {
      list: () => drivers.map((d) => d.info),
      get: (engine: string) => {
        const found = drivers.find((d) => d.info.engine === engine);
        if (!found) throw Object.assign(new Error('no driver'), { code: 'UNSUPPORTED' });
        return found;
      },
    },
    events: {
      broadcast: (event: string, payload: unknown) => events.push({ event, payload }),
      toOrigin: () => undefined,
    },
    connections: { info: () => null, close: () => Promise.resolve() },
    logger: silentLogger,
  } as unknown as CoreServices;
  const ctx: HandlerContext = {
    signal: new AbortController().signal,
    origin: { id: 'o1', windowId: 'w1' },
    services,
  };
  h = {
    ...harness,
    async call(method, params) {
      const handler = HANDLERS[method] as ((p: unknown, c: HandlerContext) => unknown) | undefined;
      if (!handler) throw new Error(`No handler for ${method}`);
      return (await handler(params, ctx)) ?? null;
    },
    async choose(kind, file) {
      await pathGrantsOf(services).grant(kind, [file]);
      return file;
    },
  };
  openssh.entries = [];
});

afterEach(() => {
  h.store.close();
  rmSync(h.dir, { recursive: true, force: true });
});

const draft = (extra: Partial<ConnectionDraft> = {}): ConnectionDraft => ({
  name: 'Local',
  engine: 'postgres',
  groupId: null,
  color: null,
  environment: 'development',
  safeMode: 'default',
  host: 'localhost',
  port: 5432,
  socketPath: null,
  database: 'app',
  user: 'me',
  file: null,
  ssl: { mode: 'prefer', caFile: null, certFile: null, keyFile: null },
  ssh: null,
  options: {},
  secretPolicy: {},
  ...extra,
});

type Config = {
  id: string;
  name: string;
  storedSecrets: string[];
  secretPolicy: object;
  groupId: string | null;
};
const save = async (extra: Partial<ConnectionDraft> = {}): Promise<Config> =>
  (await h.call('connections.save', { draft: draft(extra) })) as Config;

describe('connections.save', () => {
  it('stores only the ciphertext secrets.encrypt returns, and never returns a secret', async () => {
    const saved = await save({ secrets: { dbPassword: PASSWORD, 'sshPassphrase:0': PASSPHRASE } });
    expect(h.encrypt).toHaveBeenCalledWith(PASSWORD);
    expect(h.store.secrets.get(saved.id, 'dbPassword')).toEqual({
      ciphertext: encrypted(PASSWORD),
      backend: 'test',
    });
    expect(saved.storedSecrets).toEqual(['dbPassword', 'sshPassphrase:0']);
    expect(saved).not.toHaveProperty('secrets');
    const responses = [
      saved,
      await h.call('connections.get', { id: saved.id }),
      await h.call('connections.list', undefined),
    ];
    for (const response of responses) {
      const text = JSON.stringify(response);
      expect(text).not.toContain(PASSWORD);
      expect(text).not.toContain(PASSPHRASE);
      expect(text).not.toContain(encrypted(PASSWORD));
    }
  });

  it('creates with a new id, timestamps and the next order in its group; updates keep id, createdAt and order', async () => {
    const first = await save();
    const second = (await save({ name: 'Other' })) as Config & { order: number; createdAt: string };
    expect(second.id).not.toBe(first.id);
    expect(second.order).toBe(1);
    const updated = (await h.call('connections.save', {
      draft: { ...draft({ name: 'Renamed' }), id: second.id },
    })) as Config & { order: number; createdAt: string };
    expect(updated).toMatchObject({ id: second.id, name: 'Renamed', order: 1, createdAt: second.createdAt });
  });

  it('keeps stored secrets the draft leaves out, and deletes the ones it sets to null', async () => {
    const saved = await save({ secrets: { dbPassword: PASSWORD, 'sshPassword:0': 'x-ssh' } });
    const updated = (await h.call('connections.save', {
      draft: { ...draft({ secrets: { 'sshPassword:0': null } }), id: saved.id },
    })) as Config;
    expect(updated.storedSecrets).toEqual(['dbPassword']);
    expect(h.store.secrets.get(saved.id, 'sshPassword:0')).toBeNull();
  });

  it('rejects an unknown engine, an unknown id or group, and writes nothing', async () => {
    await expect(save({ engine: 'oracle' })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(save({ groupId: 'nope' })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(h.call('connections.save', { draft: { ...draft(), id: 'nope' } })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(h.store.connections.list()).toEqual([]);
  });

  it('writes nothing when encryption fails', async () => {
    h.encrypt.mockRejectedValueOnce(Object.assign(new Error('locked'), { code: 'SECRET_UNAVAILABLE' }));
    await expect(save({ secrets: { dbPassword: PASSWORD } })).rejects.toThrow('locked');
    expect(h.store.connections.list()).toEqual([]);
  });

  it("with weak secret storage, defaults new secrets to 'ask' and does not store them, unless the draft says 'store'", async () => {
    h.status = { available: true, backend: 'basic_text', weak: true };
    const asked = await save({ secrets: { dbPassword: PASSWORD } });
    expect(asked.secretPolicy).toEqual({ dbPassword: 'ask' });
    expect(asked.storedSecrets).toEqual([]);
    expect(h.encrypt).not.toHaveBeenCalled();
    const stored = await save({ secrets: { dbPassword: PASSWORD }, secretPolicy: { dbPassword: 'store' } });
    expect(stored.secretPolicy).toEqual({ dbPassword: 'store' });
    expect(stored.storedSecrets).toEqual(['dbPassword']);
  });

  it("never stores a secret whose policy is 'ask', and drops one already stored", async () => {
    const saved = await save({ secrets: { dbPassword: PASSWORD } });
    const updated = (await h.call('connections.save', {
      draft: { ...draft({ secretPolicy: { dbPassword: 'ask' } }), id: saved.id },
    })) as Config;
    expect(updated.storedSecrets).toEqual([]);
    const again = await save({ secrets: { dbPassword: PASSWORD }, secretPolicy: { dbPassword: 'ask' } });
    expect(again.storedSecrets).toEqual([]);
  });

  it('saves without asking main for the secret status when there is nothing to store', async () => {
    h.status = null;
    expect((await save()).storedSecrets).toEqual([]);
  });

  it('leaves no plaintext secret in the database file or its WAL', async () => {
    await save({ secrets: { dbPassword: PASSWORD, 'sshPassphrase:0': PASSPHRASE } });
    const file = path.join(h.dir, 'suite.db');
    const bytes = Buffer.concat([readFileSync(file), readFileSync(`${file}-wal`)]);
    expect(bytes.includes(encrypted(PASSWORD))).toBe(true); // reading the right bytes
    expect(bytes.includes(PASSWORD)).toBe(false);
    expect(bytes.includes(PASSPHRASE)).toBe(false);
  });

  it('never approves a pre-connect command, whatever extra fields the request carries (database 1.x amendment 2)', async () => {
    const preConnect: PreConnectCommand = {
      command: '/usr/bin/true',
      args: ['--version'],
      env: {},
      cwd: null,
      output: 'none',
      timeoutSeconds: 30,
    };
    const request = {
      draft: {
        ...draft({ preConnect }),
        preConnectApproved: true,
        approved: true,
        approvals: ['a'.repeat(64)],
      },
      preConnectApproved: true,
    };
    // As the RPC server does: the catalog's schema parses the params, dropping fields it doesn't know.
    const params = CORE_METHODS['connections.save'].params.parse(request);
    expect(params.draft).not.toHaveProperty('preConnectApproved');
    const saved = await h.call('connections.save', params);
    expect(saved).toMatchObject({ preConnect });
    expect(JSON.stringify(saved)).not.toMatch(/approv/i);
    const db = new Database(path.join(h.dir, 'suite.db'), { readonly: true });
    try {
      expect(db.prepare('SELECT count(*) AS n FROM program_approvals').get()).toEqual({ n: 0 });
    } finally {
      db.close();
    }
  });
});

describe('connections: get, delete, duplicate, move', () => {
  it('get and delete answer NOT_FOUND for an unknown id; delete removes its secrets', async () => {
    await expect(h.call('connections.get', { id: 'nope' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(h.call('connections.delete', { id: 'nope' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const saved = await save({ secrets: { dbPassword: PASSWORD } });
    await h.call('connections.delete', { id: saved.id });
    expect(h.store.secrets.keys(saved.id)).toEqual([]);
    expect(h.store.connections.get(saved.id)).toBeNull();
  });

  it('duplicates with a new id and name, copying stored secrets', async () => {
    const saved = await save({ secrets: { dbPassword: PASSWORD } });
    const copy = (await h.call('connections.duplicate', { id: saved.id })) as Config;
    expect(copy.id).not.toBe(saved.id);
    expect(copy.name).toBe('Local copy');
    expect(copy.storedSecrets).toEqual(['dbPassword']);
    expect(h.store.secrets.get(copy.id, 'dbPassword')).toEqual(h.store.secrets.get(saved.id, 'dbPassword'));
  });

  it('lists connections with groups, and moves them', async () => {
    const group = (await h.call('groups.save', {
      group: { name: 'Work', parentId: null, order: 0, collapsed: false },
    })) as { id: string };
    const saved = await save();
    await h.call('connections.move', { items: [{ id: saved.id, groupId: group.id, order: 3 }] });
    expect(await h.call('connections.list', undefined)).toMatchObject({
      connections: [{ id: saved.id, groupId: group.id, order: 3 }],
      groups: [{ id: group.id, name: 'Work' }],
    });
  });
});

describe('connections.parseUrl', () => {
  it('delegates to the driver chosen by URL scheme', async () => {
    const parse = vi
      .spyOn(drivers[0] as DriverDescriptor, 'parseUrl')
      .mockReturnValue({ draft: { engine: 'postgres' }, warnings: [] });
    await h.call('connections.parseUrl', { url: 'postgresql://me@db/app' });
    expect(parse).toHaveBeenCalledWith('postgresql://me@db/app');
  });

  it('delegates to the driver chosen by file extension', async () => {
    expect(await h.call('connections.parseUrl', { url: '/data/Shop.DB' })).toEqual({
      draft: { engine: 'sqlite', file: '/data/Shop.DB' },
      warnings: [],
    });
  });

  it('rejects a URL no driver handles', async () => {
    await expect(h.call('connections.parseUrl', { url: 'oracle://x' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    await expect(h.call('connections.parseUrl', { url: 'not a url' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });
});

describe('connections.exportFile and importFile', () => {
  const exportPath = (): string => path.join(h.dir, 'out', 'connections.json');

  it('exports the chosen connections and their groups, without secrets', async () => {
    const parent = (await h.call('groups.save', {
      group: { name: 'Work', parentId: null, order: 0, collapsed: false },
    })) as { id: string };
    const child = (await h.call('groups.save', {
      group: { name: 'Prod', parentId: parent.id, order: 0, collapsed: false },
    })) as { id: string };
    await h.call('groups.save', { group: { name: 'Unrelated', parentId: null, order: 1, collapsed: false } });
    const a = await save({ groupId: child.id, secrets: { dbPassword: PASSWORD } });
    await save({ name: 'Not exported' });
    await h.choose('write', exportPath());
    expect(await h.call('connections.exportFile', { ids: [a.id], filePath: exportPath() })).toEqual({
      count: 1,
    });
    const text = readFileSync(exportPath(), 'utf8');
    expect(text).not.toContain(PASSWORD);
    expect(text).not.toContain(encrypted(PASSWORD));
    const file = JSON.parse(text) as {
      format: string;
      version: number;
      groups: unknown[];
      connections: object[];
    };
    expect(file).toMatchObject({ format: 'suite-connections', version: 1 });
    expect(file.groups.map((g) => (g as { name: string }).name).sort()).toEqual(['Prod', 'Work']);
    expect(file.connections).toHaveLength(1);
    expect(file.connections[0]).not.toHaveProperty('storedSecrets');
    expect(file.connections[0]).not.toHaveProperty('secrets');
    await expect(
      h.call('connections.exportFile', { ids: ['nope'], filePath: exportPath() }),
    ).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('imports with new ids, recreating groups, renaming on conflict and skipping bad entries', async () => {
    const group = (await h.call('groups.save', {
      group: { name: 'Work', parentId: null, order: 0, collapsed: false },
    })) as { id: string };
    const a = await save({ name: 'Shop', groupId: group.id, secrets: { dbPassword: PASSWORD } });
    await h.choose('write', exportPath());
    await h.call('connections.exportFile', { ids: [a.id], filePath: exportPath() });
    await h.choose('import', exportPath());
    const file = JSON.parse(readFileSync(exportPath(), 'utf8')) as { connections: object[] };
    file.connections.push({ name: 'Broken', engine: 'postgres' });
    file.connections.push({ ...(file.connections[0] as object), name: 'Oracle', engine: 'oracle' });
    writeFileSync(exportPath(), JSON.stringify(file));

    const result = (await h.call('connections.importFile', { filePath: exportPath() })) as {
      imported: string[];
      skipped: { name: string; reason: string }[];
    };
    expect(result.imported).toHaveLength(1);
    expect(result.skipped.map((s) => s.name)).toEqual(['Broken', 'Oracle']);
    const imported = h.store.connections.get(result.imported[0] ?? '');
    expect(imported?.id).not.toBe(a.id);
    expect(imported?.name).toBe('Shop (imported)');
    expect(imported?.storedSecrets).toEqual([]);
    const importedGroup = h.store.groups.list().find((g) => g.id === imported?.groupId);
    expect(importedGroup?.name).toBe('Work');

    const again = (await h.call('connections.importFile', { filePath: exportPath() })) as {
      imported: string[];
    };
    expect(h.store.connections.get(again.imported[0] ?? '')?.name).toBe('Shop (imported 2)');
  });

  it('rejects a file that is missing or not a connections file', async () => {
    await expect(
      h.call('connections.importFile', { filePath: await h.choose('import', path.join(h.dir, 'none.json')) }),
    ).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    mkdirSync(path.join(h.dir, 'out'), { recursive: true });
    writeFileSync(exportPath(), '{"format":"other"}');
    await h.choose('import', exportPath());
    await expect(h.call('connections.importFile', { filePath: exportPath() })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    writeFileSync(exportPath(), 'not json');
    await expect(h.call('connections.importFile', { filePath: exportPath() })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });

  // fix/test-secret-endpoint: the file is read like another app's, capped, in a reader thread with a deadline.
  it('refuses a connections file over the import cap before parsing it', async () => {
    mkdirSync(path.join(h.dir, 'out'), { recursive: true });
    writeFileSync(exportPath(), '');
    truncateSync(exportPath(), SETTINGS_FILE_MAX_BYTES + 1);
    await h.choose('import', exportPath());
    const refused = h.call('connections.importFile', { filePath: exportPath() });
    await expect(refused).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(refused).rejects.toThrow(/is over 16 MB/);
  });

  it("exports only to the save dialog's path and imports only the open dialog's file", async () => {
    const a = await save({ name: 'Shop' });
    const notChosen = { code: 'INVALID_INPUT', data: { reason: 'notChosen' } };
    await expect(
      h.call('connections.exportFile', { ids: [a.id], filePath: exportPath() }),
    ).rejects.toMatchObject(notChosen);
    expect(existsSync(path.join(h.dir, 'out'))).toBe(false);
    mkdirSync(path.join(h.dir, 'out'));
    writeFileSync(exportPath(), '{"format":"suite-connections","version":1,"groups":[],"connections":[]}');
    await h.choose('write', exportPath());
    await expect(h.call('connections.importFile', { filePath: exportPath() })).rejects.toMatchObject(
      notChosen,
    );
  });

  it('connections.importFile and external.read refuse a read grant and accept import', async () => {
    // ROB-121: a file the core parses into connections is chosen for that (`import`), not to read into a database.
    mkdirSync(path.join(h.dir, 'out'));
    writeFileSync(exportPath(), '{"format":"suite-connections","version":1,"groups":[],"connections":[]}');
    await h.choose('read', exportPath());
    await expect(h.call('connections.importFile', { filePath: exportPath() })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'notChosen' },
    });
    await h.choose('import', exportPath());
    expect(await h.call('connections.importFile', { filePath: exportPath() })).toEqual({
      imported: [],
      skipped: [],
    });
  });
});

describe('groups', () => {
  it('creates, updates, deletes and reorders, checking ids', async () => {
    const g = (await h.call('groups.save', {
      group: { name: 'Work', parentId: null, order: 0, collapsed: false },
    })) as { id: string };
    await h.call('groups.save', {
      group: { id: g.id, name: 'Job', parentId: null, order: 0, collapsed: true },
    });
    expect(h.store.groups.list()).toEqual([
      { id: g.id, name: 'Job', parentId: null, order: 0, collapsed: true },
    ]);
    await expect(
      h.call('groups.save', { group: { id: 'nope', name: 'x', parentId: null, order: 0, collapsed: false } }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      h.call('groups.save', { group: { name: 'x', parentId: 'nope', order: 0, collapsed: false } }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(h.call('groups.delete', { id: 'nope', moveChildrenTo: null })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await h.call('groups.reorder', { items: [{ id: g.id, parentId: null, order: 4 }] });
    expect(h.store.groups.list()[0]?.order).toBe(4);
    await h.call('groups.delete', { id: g.id, moveChildrenTo: null });
    expect(h.store.groups.list()).toEqual([]);
  });
});

describe('groups: cycles', () => {
  it('refuses to make a group its own ancestor, by save or by reorder', async () => {
    const save = async (name: string, parentId: string | null, id?: string) =>
      (await h.call('groups.save', {
        group: { ...(id === undefined ? {} : { id }), name, parentId, order: 0, collapsed: false },
      })) as { id: string };
    const a = await save('A', null);
    const b = await save('B', a.id);
    const c = await save('C', b.id);
    await expect(save('A', c.id, a.id)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(
      h.call('groups.reorder', { items: [{ id: a.id, parentId: c.id, order: 0 }] }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(
      h.call('groups.reorder', {
        items: [
          { id: c.id, parentId: a.id, order: 0 },
          { id: a.id, parentId: c.id, order: 0 },
        ],
      }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(h.store.groups.list().map((g) => [g.name, g.parentId])).toEqual([
      ['A', null],
      ['B', a.id],
      ['C', b.id],
    ]);
    // Moving C to the top first makes A under C legal.
    await h.call('groups.reorder', {
      items: [
        { id: c.id, parentId: null, order: 1 },
        { id: a.id, parentId: c.id, order: 0 },
      ],
    });
    expect(h.store.groups.list().find((g) => g.id === a.id)?.parentId).toBe(c.id);
  });
});

describe('knownHosts', () => {
  it('lists an OpenSSH host and key listed twice once', async () => {
    const line = {
      hosts: ['bastion'],
      hashed: false,
      keyType: 'ssh-ed25519',
      keyBase64: 'AAAA',
      marker: null,
    };
    openssh.entries = [line, { ...line }];
    const list = (await h.call('knownHosts.list', undefined)) as { id: string }[];
    expect(list).toHaveLength(1);
  });

  it("lists {brand}'s entries and OpenSSH's, read-only; removes only {brand}'s", async () => {
    const own = h.store.knownHosts.add({
      host: 'db',
      port: 22,
      keyType: 'ssh-ed25519',
      fingerprintSha256: 'SHA256:a',
    });
    openssh.entries = [
      {
        hosts: ['bastion', '[bastion]:2222'],
        hashed: false,
        keyType: 'ssh-ed25519',
        keyBase64: 'AAAA',
        marker: null,
      },
      { hosts: ['|1|salt|hash'], hashed: true, keyType: 'ssh-rsa', keyBase64: 'BBBB', marker: null },
      {
        hosts: ['*.example.com'],
        hashed: false,
        keyType: 'ssh-rsa',
        keyBase64: 'CCCC',
        marker: '@cert-authority',
      },
    ];
    const list = (await h.call('knownHosts.list', undefined)) as {
      id: string;
      host: string;
      port: number;
      source: string;
      fingerprintSha256: string;
    }[];
    expect(list.map((k) => [k.host, k.port, k.source])).toEqual([
      ['db', 22, 'suite'],
      ['bastion', 22, 'openssh'],
      ['bastion', 2222, 'openssh'],
      ['|1|salt|hash', 22, 'openssh'],
    ]);
    // SHA256 of the decoded key, base64 without padding, as OpenSSH prints it.
    expect(list[1]?.fingerprintSha256).toBe('SHA256:cJ6AyISHokEeHuTfufIqhhSS0gxHZRUMDHlKvXD4FHw');
    const fromOpenSsh = list[1]?.id ?? '';
    await expect(h.call('knownHosts.remove', { id: fromOpenSsh })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    await expect(h.call('knownHosts.remove', { id: 'nope' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await h.call('knownHosts.remove', { id: own.id });
    expect(h.store.knownHosts.list()).toEqual([]);
  });
});

describe('settings', () => {
  it('broadcasts settings.changed with the keys that changed', async () => {
    await h.call('settings.set', { key: 'editor.fontSize', value: 16 });
    expect(h.events).toEqual([
      {
        event: 'settings.changed',
        payload: { settings: { ...defaultSettings(), 'editor.fontSize': 16 }, keys: ['editor.fontSize'] },
      },
    ]);
    await h.call('settings.reset', { keys: ['editor.fontSize'] });
    await h.call('settings.reset', {});
    expect(h.events.map((e) => (e.payload as { keys: string[] }).keys.length)).toEqual([
      1,
      1,
      Object.keys(defaultSettings()).length,
    ]);
  });

  it('rejects an invalid value without broadcasting', async () => {
    await expect(h.call('settings.set', { key: 'editor.fontSize', value: 99 })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    expect(h.events).toEqual([]);
    expect(await h.call('settings.get', undefined)).toEqual(defaultSettings());
  });
});

describe('history, saved queries, workspace, drafts and UI state', () => {
  it('searches, deletes and clears history', async () => {
    h.store.history.add(historyEntry('2026-10-01T00:00:00.000Z', { sql: 'SELECT * FROM users' }));
    h.store.history.add(historyEntry('2026-10-02T00:00:00.000Z', { sql: 'SELECT 2', connectionId: 'c2' }));
    const found = (await h.call('history.search', { text: 'users', limit: 10 })) as { id: string }[];
    expect(found).toHaveLength(1);
    await h.call('history.delete', { ids: [found[0]?.id ?? ''] });
    await h.call('history.clear', { connectionId: 'c1' });
    expect(await h.call('history.search', { limit: 10 })).toHaveLength(1);
    await h.call('history.clear', {});
    expect(await h.call('history.search', { limit: 10 })).toEqual([]);
  });

  it('saves queries and folders with ids and timestamps, answering NOT_FOUND for unknown ids', async () => {
    const folder = (await h.call('savedQueries.saveFolder', {
      folder: { name: 'F', parentId: null, order: 0 },
    })) as {
      id: string;
    };
    const query = (await h.call('savedQueries.save', {
      query: { name: 'Q', sql: 'SELECT 1', folderId: folder.id, connectionId: null, order: 0 },
    })) as { id: string; createdAt: string; updatedAt: string };
    expect(query.createdAt).toBe(query.updatedAt);
    const updated = (await h.call('savedQueries.save', {
      query: { id: query.id, name: 'Q2', sql: 'SELECT 2', folderId: folder.id, connectionId: null, order: 0 },
    })) as { createdAt: string };
    expect(updated.createdAt).toBe(query.createdAt);
    await expect(
      h.call('savedQueries.save', {
        query: { id: 'nope', name: 'Q', sql: '', folderId: null, connectionId: null, order: 0 },
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(h.call('savedQueries.delete', { id: 'nope' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(h.call('savedQueries.deleteFolder', { id: 'nope' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await h.call('savedQueries.deleteFolder', { id: folder.id });
    await h.call('savedQueries.move', { items: [{ id: query.id, folderId: null, order: 2 }] });
    expect(await h.call('savedQueries.list', undefined)).toMatchObject({
      queries: [{ id: query.id, folderId: null, order: 2 }],
      folders: [],
    });
  });

  it("keeps a saved query's meta when a save leaves it out, and clears it with an empty one (WP 5.15, K3)", async () => {
    const chart = {
      type: 'bar' as const,
      x: 'status',
      series: [{ column: 'total', aggregate: 'sum' as const }],
    };
    const query = (await h.call('savedQueries.save', {
      query: { name: 'Q', sql: 'SELECT 1', folderId: null, connectionId: null, order: 0, meta: { chart } },
    })) as { id: string };
    const resaved = (await h.call('savedQueries.save', {
      query: { id: query.id, name: 'Q', sql: 'SELECT 2', folderId: null, connectionId: null, order: 0 },
    })) as { sql: string; meta?: unknown };
    expect(resaved).toMatchObject({ sql: 'SELECT 2', meta: { chart } });
    const cleared = (await h.call('savedQueries.save', {
      query: {
        id: query.id,
        name: 'Q',
        sql: 'SELECT 2',
        folderId: null,
        connectionId: null,
        order: 0,
        meta: {},
      },
    })) as { meta?: { chart?: unknown } };
    expect(cleared.meta?.chart).toBeUndefined();
    const fresh = (await h.call('savedQueries.save', {
      query: { name: 'New', sql: 'SELECT 3', folderId: null, connectionId: null, order: 1 },
    })) as { meta?: unknown };
    expect(fresh.meta).toBeUndefined();
  });

  it('serves workspace, drafts and UI state', async () => {
    const layout = {
      sidebarWidth: 260,
      rightPanel: { open: false, width: 320, view: null },
      bottomPanel: { open: false, height: 200, view: null },
    };
    const state = {
      windowId: 'w1',
      activeApplet: 'database',
      database: { activeConnectionId: null, connections: [], layout },
      applets: {},
      activeProject: null,
    };
    await h.call('workspace.save', { state });
    expect(await h.call('workspace.load', { windowId: 'w1' })).toEqual(state);
    expect(await h.call('workspace.listWindows', undefined)).toEqual(['w1']);
    await h.call('workspace.deleteWindow', { windowId: 'w1' });
    expect(await h.call('workspace.load', { windowId: 'w1' })).toBeNull();
    const d = {
      tabId: 't1',
      content: 'SELECT',
      cursor: 1,
      selection: null,
      updatedAt: '2026-10-02T00:00:00.000Z',
    };
    await h.call('drafts.save', { draft: d });
    expect(await h.call('drafts.get', { tabId: 't1' })).toEqual(d);
    await h.call('drafts.delete', { tabId: 't1' });
    expect(await h.call('drafts.get', { tabId: 't1' })).toBeNull();
    expect(await h.call('uiState.get', { key: 'k' })).toEqual({ value: null });
    await h.call('uiState.set', { key: 'k', value: [1, 2] });
    expect(await h.call('uiState.get', { key: 'k' })).toEqual({ value: [1, 2] });
  });
});

describe('app', () => {
  it('reports versions, the data and home directories and the secret status', async () => {
    expect(await h.call('app.info', undefined)).toMatchObject({
      contractVersion: CONTRACT_VERSION,
      platform: process.platform,
      arch: process.arch,
      dataDir: path.join(h.dir, 'data'),
      homeDir: homedir(),
      secretStorage: { available: true, backend: 'keychain', weak: false },
    });
  });

  it('reports secret storage as unavailable when main cannot say', async () => {
    h.status = null;
    expect(await h.call('app.info', undefined)).toMatchObject({
      secretStorage: { available: false, backend: 'unavailable', weak: false },
    });
  });

  it('builds a diagnostics bundle with no secret values in it', async () => {
    await save({ secrets: { dbPassword: PASSWORD }, user: 'diag-user' });
    const logs = path.join(h.dir, 'logs');
    mkdirSync(logs, { recursive: true });
    const lines = Array.from({ length: 600 }, (_, i) =>
      JSON.stringify({ time: '2026-10-02T00:00:00.000Z', level: 'info', msg: `line ${i}` }),
    );
    // Written by hand, as if an older version had logged them unredacted.
    lines.push(JSON.stringify({ level: 'error', msg: 'connect failed', password: PASSWORD }));
    lines.push(JSON.stringify({ level: 'error', msg: `postgres://me:${PASSPHRASE}@db/app failed` }));
    lines.push(`not json postgres://me:${PASSPHRASE}@db/app`);
    writeFileSync(path.join(logs, 'core.log'), `${lines.join('\n')}\n`);

    const { text } = (await h.call('app.diagnostics', undefined)) as { text: string };
    expect(text).toContain(process.platform);
    expect(text).toContain('postgres');
    expect(text).toContain('keychain');
    expect(text).toContain('line 599');
    expect(text).not.toContain('line 102'); // only the last 500 lines
    for (const secret of [PASSWORD, PASSPHRASE, encrypted(PASSWORD)]) expect(text).not.toContain(secret);
  });
});
