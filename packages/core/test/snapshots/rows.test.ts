import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  utimesSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import Database from 'better-sqlite3';
import { CAPTURE_REDACTED, type RowsDiff } from '@suite/contracts';
import { createCoreClient, createMemoryPair } from '@suite/rpc';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { savedGrantsOf } from '#core/files';
import { silentLogger, startCore, type CoreHandle } from '#core/index';
import type { SafetyGateInput } from '#core/services';
import { snapshotsApi } from '#core/snapshots/api';
import { snapshotsDir } from '#core/snapshots/engines';
import { MANIFEST, readManifest } from '#core/snapshots/rows/manifest';
import { takeRows } from '#core/snapshots/rows/take';
import { snapshotsOf } from '#core/snapshots/service';
import type { SnapshotRow } from '#core/store/types';
import { fakeMain, windowA } from '../runtime/fakes';

// Capture and snapshot design §10.3, §11, §14 and §16.3 (WP 13.19b), on a real core and a SQLite branch database: a
// rows snapshot is each table's rows in key order, read only through the gate's app reads, in a 0700 folder of 0600
// files that the snapshot list never shows; two of them make a step diff, which deletes both and is kept for
// snapshots.diff.get; only a branch site's own local database is read; the 256 MB cap stops a snapshot and the diff
// counts what it didn't read; and the sweep removes rows snapshots a day old and folders a crash left.

const cores: CoreHandle[] = [];
const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const core of cores.splice(0)) core.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const temp = () => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'suite-rows-')));
  dirs.push(dir);
  return dir;
};
const signal = () => new AbortController().signal;

/** A core, and a SQLite database a branch site's record names (unless `branch` is false). */
async function boot(options: { branch?: boolean; environment?: 'local' | 'staging' } = {}) {
  const dataDir = temp();
  const core = startCore({
    parentPort: null,
    paths: { dataDir, tempDir: path.join(dataDir, 'tmp'), logsDir: path.join(dataDir, 'logs') },
    logger: silentLogger,
    main: fakeMain().main,
    validateResults: true,
  });
  cores.push(core);
  const [transport, server] = createMemoryPair();
  core.connect(server);
  const client = createCoreClient(transport, { windowId: 'a', validateResults: true });
  const worktree = temp();
  const file = path.join(worktree, 'database.sqlite');
  const db = new Database(file);
  db.exec(`
    CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT, api_token TEXT);
    INSERT INTO items (name, api_token) VALUES ('a', 't1'), ('b', 't2'), ('c', 't3');
    CREATE TABLE tags (name TEXT PRIMARY KEY COLLATE NOCASE, n INTEGER);
    INSERT INTO tags VALUES ('b', 1), ('A', 2), ('é', 3), ('Z', 4);
    CREATE TABLE log (message TEXT);
    INSERT INTO log VALUES ('one'), ('two');
  `);
  db.close();
  await savedGrantsOf(core.services).grant('database', [file]);
  const saved = await client.connections.save({
    draft: {
      name: 'shop-feature',
      engine: 'sqlite',
      groupId: null,
      color: null,
      environment: options.environment ?? 'local',
      safeMode: 'off',
      host: null,
      port: null,
      socketPath: null,
      database: null,
      user: null,
      file,
      ssl: { mode: 'disable', caFile: null, certFile: null, keyFile: null },
      ssh: null,
      options: {},
      secretPolicy: {},
    },
  });
  if (options.branch !== false)
    core.services.store.sites.insert({
      name: 'shop · feature',
      slug: 'feature-shop',
      rootPath: worktree,
      projectId: null,
      environmentKey: null,
      phpSetting: '',
      processes: {},
      branch: {
        name: 'feature',
        slug: 'feature',
        ref: 'feature',
        head: { sha: 'a'.repeat(40), subject: 'Work', fetchedAt: null },
        mainSiteId: 'main',
        worktreePath: worktree,
        database: { engine: 'sqlite', name: 'database.sqlite', connectionId: null, file, createdBy: 'sites' },
        run: null,
      },
    });
  const target = { connectionId: saved.id, database: 'main' };
  return { core, client, file, target, dataDir, api: snapshotsApi(core.services) };
}

const exec = (file: string, sql: string) => {
  const db = new Database(file);
  try {
    db.exec(sql);
  } finally {
    db.close();
  }
};

describe('a rows snapshot and its step diff', () => {
  it('reads each table in key order into its own folder, and two make a diff that deletes both', async () => {
    const { core, client, file, target, dataDir, api } = await boot();
    const { snapshotId: before } = await api.rows(target, windowA, signal());
    const folder = path.join(snapshotsDir(dataDir), before);
    expect(statSync(folder).mode & 0o777).toBe(0o700);
    for (const name of readdirSync(folder)) {
      expect(statSync(path.join(folder, name)).mode & 0o777).toBe(0o600);
      // A secret column outside the key is kept as its digest only.
      expect(readFileSync(path.join(folder, name), 'utf8')).not.toMatch(/"t[123]"/);
    }
    const manifest = await readManifest(folder);
    expect(manifest.tables.map((t) => [t.name, t.key, t.rows, t.read])).toEqual([
      ['items', ['id'], 3, true],
      ['log', null, 2, true],
      ['tags', ['name'], 4, true],
    ]);
    expect(await client.snapshots.list({})).toEqual([]);

    exec(
      file,
      `UPDATE items SET name = 'B', api_token = 't9' WHERE id = 2; DELETE FROM items WHERE id = 3;
       INSERT INTO items (id, name, api_token) VALUES (4, 'd', 't4'); INSERT INTO tags VALUES ('a2', 5);
       INSERT INTO log VALUES ('three');`,
    );
    const { snapshotId: after } = await api.rows(target, windowA, signal());
    const result = await api.diff(before, after, signal());
    expect(result.tables).toEqual([
      {
        name: 'items',
        inserted: [{ id: 4, name: 'd', api_token: CAPTURE_REDACTED }],
        updated: [
          {
            key: { id: 2 },
            changes: {
              name: { from: 'b', to: 'B' },
              api_token: { from: CAPTURE_REDACTED, to: CAPTURE_REDACTED },
            },
          },
        ],
        deleted: [{ id: 3, name: 'c', api_token: CAPTURE_REDACTED }],
        omitted: 0,
        keyless: false,
      },
      { name: 'log', inserted: [], updated: [], deleted: [], omitted: 1, keyless: true },
      // The text key's NOCASE collation is set aside for byte order, so the merge sees one new row and nothing else.
      {
        name: 'tags',
        inserted: [{ name: 'a2', n: 5 }],
        updated: [],
        deleted: [],
        omitted: 0,
        keyless: false,
      },
    ]);
    expect(result.omittedTables).toBe(0);
    for (const id of [before, after]) {
      expect(existsSync(path.join(snapshotsDir(dataDir), id))).toBe(false);
      expect(core.services.store.snapshots.get(id)).toBeNull();
    }
    expect(await client.snapshots.diff.get({ diffId: result.id })).toEqual(result);
  });

  it('reads only through the safety gate’s app reads', async () => {
    const { core, target, api } = await boot();
    const checked: SafetyGateInput[] = [];
    const check = core.services.safety.check.bind(core.services.safety);
    vi.spyOn(core.services.safety, 'check').mockImplementation((request) => {
      checked.push(request);
      return check(request);
    });
    await api.rows(target, windowA, signal());
    expect(checked.length).toBeGreaterThan(0);
    expect(checked.every((request) => request.origin === 'app')).toBe(true);
    const sqls = checked.flatMap((request) => request.statements.map((s) => s.sql));
    expect(sqls.some((sql) => sql.includes('sqlite_master'))).toBe(true);
    expect(sqls).toContain('SELECT * FROM "items" ORDER BY "id" COLLATE BINARY');
    expect(sqls).toContain('SELECT count(*) FROM "log"');
    expect(sqls.every((sql) => /^\s*SELECT\b/i.test(sql))).toBe(true);
  });

  it('refuses a database that isn’t a branch site’s, and one that isn’t local', async () => {
    const plain = await boot({ branch: false });
    await expect(plain.api.rows(plain.target, windowA, signal())).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'targetNotLocal' },
    });
    const staging = await boot({ environment: 'staging' });
    await expect(staging.api.rows(staging.target, windowA, signal())).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'targetNotLocal' },
    });
    const dir = snapshotsDir(plain.dataDir);
    expect(existsSync(dir) ? readdirSync(dir) : []).toEqual([]);
  });

  it('stops at the cap, and the diff counts the tables a snapshot didn’t read', async () => {
    const { core, target, dataDir, api } = await boot();
    const { snapshotId: before } = await takeRows(core.services, target, windowA, signal(), { maxBytes: 40 });
    const manifest = await readManifest(path.join(snapshotsDir(dataDir), before));
    expect(manifest.tables.filter((t) => !t.read).length).toBeGreaterThan(0);
    const { snapshotId: after } = await api.rows(target, windowA, signal());
    const result = await api.diff(before, after, signal());
    expect(result.omittedTables).toBe(manifest.tables.filter((t) => !t.read).length);
  });

  it('refuses a diff of an unknown snapshot, of one snapshot with itself, or of one not finished', async () => {
    const { core, target, dataDir, api } = await boot();
    const { snapshotId } = await api.rows(target, windowA, signal());
    await expect(
      api.diff(snapshotId, '0192f3a4-7b2c-4d4e-8f90-000000000000', signal()),
    ).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(api.diff(snapshotId, snapshotId, signal())).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    // One still being taken (its record has no size yet) is left alone.
    const row = core.services.store.snapshots.get(snapshotId)!;
    const { snapshotId: other } = await api.rows(target, windowA, signal());
    core.services.store.snapshots.put({ ...row, bytes: null });
    await expect(api.diff(other, snapshotId, signal())).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(existsSync(path.join(snapshotsDir(dataDir), snapshotId, MANIFEST))).toBe(true);
    expect(core.services.store.snapshots.get(other)).not.toBeNull();
  });

  it('keeps only a session table’s count, never a value of it', async () => {
    const { file, target, dataDir, api } = await boot();
    exec(
      file,
      `CREATE TABLE sessions (id TEXT PRIMARY KEY, user_id INTEGER, payload TEXT, last_activity INTEGER);
       INSERT INTO sessions VALUES ('session-id-1', 1, 'payload-secret', 1);`,
    );
    const { snapshotId: before } = await api.rows(target, windowA, signal());
    const folder = path.join(snapshotsDir(dataDir), before);
    const manifest = await readManifest(folder);
    expect(manifest.tables.find((t) => t.name === 'sessions')).toMatchObject({
      key: null,
      file: null,
      rows: 1,
    });
    for (const name of readdirSync(folder))
      expect(readFileSync(path.join(folder, name), 'utf8')).not.toMatch(/session-id-1|payload-secret/);
    exec(file, "INSERT INTO sessions VALUES ('session-id-2', 1, 'payload-secret', 2);");
    const { snapshotId: after } = await api.rows(target, windowA, signal());
    const result = await api.diff(before, after, signal());
    expect(result.tables).toEqual([
      { name: 'sessions', inserted: [], updated: [], deleted: [], omitted: 1, keyless: true },
    ]);
  });

  it('refuses a diff whose snapshots are the wrong way round, and keeps both when a diff fails', async () => {
    const { core, target, dataDir, api } = await boot();
    const { snapshotId: before } = await api.rows(target, windowA, signal());
    const { snapshotId: after } = await api.rows(target, windowA, signal());
    const older = core.services.store.snapshots.get(before)!;
    core.services.store.snapshots.put({ ...older, createdAt: new Date(Date.now() - 60_000).toISOString() });
    await expect(api.diff(after, before, signal())).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    rmSync(path.join(snapshotsDir(dataDir), after, MANIFEST));
    await expect(api.diff(before, after, signal())).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(existsSync(path.join(snapshotsDir(dataDir), before, MANIFEST))).toBe(true);
    expect(core.services.store.snapshots.get(before)).not.toBeNull();
  });

  it('answers NOT_FOUND for a diff it doesn’t keep', async () => {
    const { client } = await boot();
    await expect(
      client.snapshots.diff.get({ diffId: '0192f3a4-7b2c-4d4e-8f90-00000000d1ff' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('answers a diff it no longer keeps from the finding that copied it, after a restart (WP 14.14a)', async () => {
    const { core, client } = await boot();
    const copy: RowsDiff = { id: '0192f3a4-7b2c-4d4e-8f90-00000000d1ff', tables: [], omittedTables: 0 };
    vi.spyOn(core.services.store.reviewFindings, 'diff').mockImplementation((id) =>
      id === copy.id ? copy : null,
    );
    expect(await client.snapshots.diff.get({ diffId: copy.id })).toEqual(copy);
  });

  it('estimates the database’s size before a snapshot, only of a branch site’s own (WP 14.14a)', async () => {
    const { api, target, file } = await boot();
    expect(await api.estimate(target, windowA, signal())).toBe(statSync(file).size);
    const plain = await boot({ branch: false });
    await expect(plain.api.estimate(plain.target, windowA, signal())).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'targetNotLocal' },
    });
  });

  it('reports a snapshot’s progress table by table, and discards an abandoned step’s (WP 14.14a)', async () => {
    const { core, api, target, dataDir } = await boot();
    const seen: { tables: number; of: number; rows: number }[] = [];
    const { snapshotId } = await api.rows(target, windowA, signal(), { onProgress: (p) => seen.push(p) });
    expect(seen).toEqual([
      { tables: 1, of: 3, rows: 3 },
      { tables: 2, of: 3, rows: 5 },
      { tables: 3, of: 3, rows: 9 },
    ]);

    await api.discard(snapshotId);
    expect(existsSync(path.join(snapshotsDir(dataDir), snapshotId))).toBe(false);
    expect(core.services.store.snapshots.get(snapshotId)).toBeNull();
    // Gone already (the sweep, or a discard before): nothing to do.
    await api.discard(snapshotId);
    // Never another kind of snapshot.
    const template: SnapshotRow = {
      id: '0192f3a4-7b2c-4d4e-8f90-00000000aaaa',
      kind: 'restorable',
      engine: 'postgres',
      connectionId: target.connectionId,
      database: 'shop',
      method: 'template',
      file: null,
      serverName: 'shop_snap',
      label: null,
      origin: 'user',
      siteId: null,
      bytes: 10,
      createdAt: new Date().toISOString(),
    };
    core.services.store.snapshots.put(template);
    await expect(api.discard(template.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(core.services.store.snapshots.get(template.id)).not.toBeNull();
  });
});

describe('the sweep', () => {
  it('removes rows snapshots a day old and folders a crash left an hour ago, and keeps the rest', async () => {
    const { core, target, dataDir, api } = await boot();
    const dir = snapshotsDir(dataDir);
    const { snapshotId: fresh } = await api.rows(target, windowA, signal());
    const { snapshotId: old } = await api.rows(target, windowA, signal());
    const row = core.services.store.snapshots.get(old)!;
    const dayAgo = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
    core.services.store.snapshots.put({ ...row, createdAt: dayAgo } satisfies SnapshotRow);
    const crashed = path.join(dir, '0192f3a4-7b2c-4d4e-8f90-0000000000c1');
    const starting = path.join(dir, '0192f3a4-7b2c-4d4e-8f90-0000000000c2');
    mkdirSync(crashed);
    mkdirSync(starting);
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
    utimesSync(crashed, twoHoursAgo, twoHoursAgo);
    const other = path.join(dir, 'not-a-snapshot');
    mkdirSync(other);
    utimesSync(other, twoHoursAgo, twoHoursAgo);

    await snapshotsOf(core.services).sweep();
    expect(existsSync(path.join(dir, fresh, MANIFEST))).toBe(true);
    expect(core.services.store.snapshots.get(fresh)).not.toBeNull();
    expect(existsSync(path.join(dir, old))).toBe(false);
    expect(core.services.store.snapshots.get(old)).toBeNull();
    expect(existsSync(crashed)).toBe(false);
    expect(existsSync(starting)).toBe(true);
    expect(existsSync(other)).toBe(true);
  });
});
