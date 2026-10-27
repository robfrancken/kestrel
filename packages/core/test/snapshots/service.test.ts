import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import Database from 'better-sqlite3';
import type { PromptRequest } from '@suite/contracts';
import { createCoreClient, createMemoryPair, type CoreClient } from '@suite/rpc';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { savedGrantsOf } from '#core/files';
import { silentLogger, startCore, type CoreHandle } from '#core/index';
import { snapshotsDir } from '#core/snapshots/engines';
import { snapshotsOf } from '#core/snapshots/service';
import type { SnapshotRow } from '#core/store/types';
import { fakeMain } from '../runtime/fakes';

// Capture and snapshot design §10–§12 and the #352 notes (WP 13.19a), on a real core and a SQLite connection: a
// restore that replaces the database waits for the typed rung and brings the data back, and only while the
// connection is closed; a snapshot never goes into another engine; a plan is applied once, not after PREVIEW_TTL_MS,
// and not once what it shows has changed, and at most 64 are kept; a snapshot past snapshots.maxGiB is refused, naming
// the largest; automatic snapshots keep the newest three per database; and the sweep clears what a crash left.

const cores: CoreHandle[] = [];
const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const core of cores.splice(0)) core.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const temp = () => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'suite-snapshots-')));
  dirs.push(dir);
  return dir;
};

const rowsIn = (file: string): number => {
  const db = new Database(file, { readonly: true });
  try {
    return (db.prepare('SELECT count(*) AS n FROM items').get() as { n: number }).n;
  } finally {
    db.close();
  }
};

/** A core, a client that answers every box as a person would (typing what a typed one asks), and a SQLite database. */
async function boot() {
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
  const client = createCoreClient(transport, { windowId: 'w1', validateResults: true });
  const asked: PromptRequest[] = [];
  client.on('prompt.request', (request: PromptRequest) => {
    asked.push(request);
    if (request.kind !== 'confirm') return;
    void client.prompts.respond({
      promptId: request.promptId,
      response: {
        kind: 'confirm',
        confirmed: true,
        ...(request.typed ? { typedText: request.typed.expected } : {}),
      },
    });
  });
  // The user's own folder: the core refuses a database file inside its own data folder.
  const file = path.join(temp(), 'shop.sqlite');
  const db = new Database(file);
  db.exec(
    "CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT); INSERT INTO items (name) VALUES ('a'), ('b'), ('c');",
  );
  db.close();
  await savedGrantsOf(core.services).grant('database', [file]);
  const saved = await client.connections.save({
    draft: {
      name: 'shop.sqlite',
      engine: 'sqlite',
      groupId: null,
      color: null,
      environment: 'local',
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
  return { core, client, asked, file, connectionId: saved.id, dataDir };
}

/** Applies a plan and waits for the snapshots.changed its job sends. */
async function applied(client: CoreClient, planId: string, confirmationToken?: string) {
  const changed = new Promise<{ snapshotId: string; reason: string }>((resolve) => {
    const off = client.on('snapshots.changed', (payload) => {
      off();
      resolve(payload);
    });
  });
  await client.snapshots.apply({ planId, ...(confirmationToken ? { confirmationToken } : {}) });
  return changed;
}

const refusal = (reason: string) => ({ code: 'INVALID_INPUT', data: { reason } });

const record = (patch: Partial<SnapshotRow>): SnapshotRow => ({
  id: '0192f3a4-7b2c-4d4e-8f90-1a2b3c4d5e6f',
  kind: 'restorable',
  engine: 'postgres',
  connectionId: 'c',
  database: 'shop',
  method: 'dump',
  file: null,
  serverName: null,
  label: null,
  origin: 'user',
  siteId: null,
  bytes: 1,
  createdAt: '2026-10-28T10:00:00.000Z',
  ...patch,
});

describe('restores', () => {
  it('replaces the database only after the typed rung, and brings its data back', async () => {
    const { client, asked, file, connectionId, dataDir } = await boot();
    const { snapshotId } = await applied(
      client,
      (await client.snapshots.plan({ action: 'create', connectionId, database: 'main', label: 'Seeded' }))
        .planId,
    );
    const [kept] = readdirSync(snapshotsDir(dataDir));
    expect(kept).toBe(`${snapshotId}.sqlite`);
    const db = new Database(file);
    db.exec('DELETE FROM items');
    db.close();
    expect(rowsIn(file)).toBe(0);

    const plan = await client.snapshots.plan({
      action: 'restore',
      snapshotId,
      into: { connectionId, database: 'main' },
    });
    expect(plan.target).toMatchObject({ database: 'main', environment: 'local', replaced: true });
    expect(await applied(client, plan.planId, plan.confirmation?.token)).toEqual({
      snapshotId,
      reason: 'restored',
    });
    expect(rowsIn(file)).toBe(3);
    const typed = asked.find((request) => request.kind === 'confirm' && request.rung === 'typed');
    expect(typed).toMatchObject({ riskClass: 'destructive', typed: { expected: 'main' } });
  });

  it('refuses to replace the file of an open connection, and a snapshot of another engine', async () => {
    const { core, client, connectionId } = await boot();
    const { snapshotId } = await applied(
      client,
      (await client.snapshots.plan({ action: 'create', connectionId, database: 'main' })).planId,
    );
    await client.connections.open({ id: connectionId });
    await expect(
      client.snapshots.plan({ action: 'restore', snapshotId, into: { connectionId, database: 'main' } }),
    ).rejects.toMatchObject(refusal('otherSessions'));

    core.services.store.snapshots.put(record({ id: '0192f3a4-7b2c-4d4e-8f90-1a2b3c4d5e70', connectionId }));
    await expect(
      client.snapshots.plan({
        action: 'restore',
        snapshotId: '0192f3a4-7b2c-4d4e-8f90-1a2b3c4d5e70',
        into: { connectionId, database: 'main' },
      }),
    ).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      message: expect.stringContaining('postgres snapshot') as string,
    });
  });
});

describe('plans', () => {
  it('are applied once, never after they expire, and never once what they show has changed', async () => {
    const { client, file, connectionId } = await boot();
    const create = () => client.snapshots.plan({ action: 'create', connectionId, database: 'main' });
    const once = await create();
    await applied(client, once.planId);
    await expect(client.snapshots.apply({ planId: once.planId })).rejects.toMatchObject({
      code: 'PREVIEW_REQUIRED',
      data: { reason: 'missing' },
    });

    const late = await create();
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 16 * 60 * 1000);
    await expect(client.snapshots.apply({ planId: late.planId })).rejects.toMatchObject({
      code: 'PREVIEW_REQUIRED',
      data: { reason: 'expired' },
    });
    vi.restoreAllMocks();

    const changed = await create();
    // The database grew: the estimate the plan showed is no longer what applying would show.
    const db = new Database(file);
    db.exec(
      `INSERT INTO items (name) SELECT 'x' || value FROM json_each('[${Array.from({ length: 2000 }, (_, n) => n).join(',')}]')`,
    );
    db.close();
    await expect(client.snapshots.apply({ planId: changed.planId })).rejects.toMatchObject({
      code: 'PREVIEW_REQUIRED',
      data: { reason: 'mismatch' },
    });
  });

  it('are kept 64 at most, the oldest going first', async () => {
    const { client, connectionId } = await boot();
    const first = await client.snapshots.plan({ action: 'create', connectionId, database: 'main' });
    for (let n = 0; n < 64; n += 1)
      await client.snapshots.plan({ action: 'create', connectionId, database: 'main' });
    await expect(client.snapshots.apply({ planId: first.planId })).rejects.toMatchObject({
      code: 'PREVIEW_REQUIRED',
    });
  });
});

describe('storage', () => {
  it('refuses a snapshot that would pass snapshots.maxGiB, naming the largest', async () => {
    const { core, client, connectionId } = await boot();
    core.services.store.settings.set('snapshots.maxGiB', 1);
    core.services.store.snapshots.put(record({ connectionId, label: 'Huge', bytes: 2 * 1024 ** 3 }));
    await expect(
      client.snapshots.plan({ action: 'create', connectionId, database: 'main' }),
    ).rejects.toMatchObject({
      ...refusal('storageFull'),
      hint: expect.stringContaining('Huge') as string,
    });
  });

  it('keeps the newest automatic snapshots per database, as many as snapshots.autoKeep says', async () => {
    const { core, connectionId, dataDir } = await boot();
    const service = snapshotsOf(core.services);
    const origin = { id: 'core', windowId: 'w1' };
    for (let n = 0; n < 4; n += 1)
      await service.restorable(
        { connectionId, database: 'main' },
        'seeded',
        origin,
        new AbortController().signal,
      );
    expect(service.list({ connectionId })).toHaveLength(3);
    expect(readdirSync(snapshotsDir(dataDir))).toHaveLength(3);
  });

  it('sweeps half-written files, files no record names, and records whose file is gone', async () => {
    const { core, connectionId, dataDir } = await boot();
    const dir = snapshotsDir(dataDir);
    mkdirSync(dir, { recursive: true });
    const part = path.join(dir, '.0192f3a4-7b2c-4d4e-8f90-1a2b3c4d5e6f.sqlite.0123456789ab.part');
    const orphan = path.join(dir, '0192f3a4-7b2c-4d4e-8f90-1a2b3c4d5e71.sqlite');
    const other = path.join(dir, 'notes.txt');
    for (const file of [part, orphan, other]) writeFileSync(file, 'x');
    core.services.store.snapshots.put(
      record({ connectionId, engine: 'sqlite', method: 'file', file: path.join(dir, 'gone.sqlite') }),
    );
    await snapshotsOf(core.services).sweep();
    expect([existsSync(part), existsSync(orphan), existsSync(other)]).toEqual([false, false, true]);
    expect(core.services.store.snapshots.list()).toEqual([]);
  });
});
