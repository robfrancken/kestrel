import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { ObjectRef } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { afterAll } from 'vitest';

import { chooseFilesFor, type TargetName } from './targets';

// A live SQLite connection on either target (WP 1.6d): the mock ships a fixture SQLite connection; the core starts
// empty, so it gets a new connection to a temporary SQLite file through connections.save (WP 1.7) and the SQLite
// driver (WP 1.3).

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** The id of a SQLite connection (not opened). */
export async function sqliteConnection(core: CoreClient, target: TargetName): Promise<string> {
  if (target === 'mock') {
    const { connections } = await core.connections.list();
    const sqlite = connections.find((c) => c.engine === 'sqlite');
    if (!sqlite) throw new Error('The mock fixture needs a SQLite connection');
    return sqlite.id;
  }
  const dir = mkdtempSync(path.join(tmpdir(), 'suite-contract-sqlite-'));
  dirs.push(dir);
  // The driver opens existing files only; an empty file is an empty SQLite database.
  const file = path.join(dir, 'contract.sqlite');
  writeFileSync(file, '');
  // The user chose it in the connection form's file picker (ROB-121).
  await chooseFilesFor(core)([file], 'database');
  const saved = await core.connections.save({
    draft: {
      name: 'contract.sqlite',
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
  return saved.id;
}

/** A SQLite connection, opened. */
export async function openSqlite(core: CoreClient, target: TargetName): Promise<string> {
  const id = await sqliteConnection(core, target);
  await core.connections.open({ id });
  return id;
}

/** The table `contract_items (id integer primary key autoincrement, label text)` that `withItems` creates. */
export const itemsRef = (connectionId: string): ObjectRef => ({
  connectionId,
  database: 'main',
  schema: null,
  name: 'contract_items',
  kind: 'table',
});

/** Opens a SQLite connection and creates `contract_items` with `rows` rows through the API (both targets). */
export async function withItems(
  core: CoreClient,
  target: TargetName,
  rows = 3,
): Promise<{ connectionId: string; ref: ObjectRef }> {
  const connectionId = await openSqlite(core, target);
  const ref = itemsRef(connectionId);
  const applied = await core.structure.apply({
    connectionId,
    database: null,
    op: {
      kind: 'createTable',
      table: {
        database: null,
        schema: null,
        name: ref.name,
        columns: [
          {
            name: 'id',
            dataType: 'INTEGER',
            nullable: false,
            default: { kind: 'none' },
            autoIncrement: true,
            comment: null,
            collation: null,
          },
          {
            name: 'label',
            dataType: 'TEXT',
            nullable: true,
            default: { kind: 'none' },
            autoIncrement: false,
            comment: null,
            collation: null,
          },
        ],
        primaryKey: ['id'],
        indexes: [],
        foreignKeys: [],
        checks: [],
        uniques: [],
        comment: null,
        options: {},
      },
    },
  });
  if (applied.status !== 'applied') throw new Error('Creating contract_items asked for a confirmation');
  if (rows > 0) {
    const committed = await core.edits.commit({
      ref,
      changes: Array.from({ length: rows }, (_, i) => ({
        op: 'insert' as const,
        values: { label: `item ${i + 1}` },
      })),
    });
    if (committed.status !== 'applied') throw new Error('Filling contract_items asked for a confirmation');
  }
  return { connectionId, ref };
}

/** Changes a saved connection's safe mode (both targets read it on every check). */
export async function setSafeMode(
  core: CoreClient,
  id: string,
  safeMode: 'off' | 'confirmWrites' | 'confirmDestructive' | 'readOnly',
): Promise<void> {
  const config = await core.connections.get({ id });
  const { order: _order, storedSecrets: _s, createdAt: _c, updatedAt: _u, lastUsedAt: _l, ...draft } = config;
  void [_order, _s, _c, _u, _l];
  await core.connections.save({ draft: { ...draft, safeMode } });
}

/**
 * Opens one of the mock's fixture connections by name (`prod-eu`, `staging-shop`, …), answering its host-key and
 * password prompts. Mock-only cases use it: the core starts with no connections.
 */
export async function openFixture(core: CoreClient, name: string): Promise<string> {
  const { connections } = await core.connections.list();
  const id = connections.find((connection) => connection.name === name)?.id;
  if (id === undefined) throw new Error(`The mock has no fixture connection named ${name}`);
  const off = core.on('prompt.request', (prompt) => {
    const response =
      prompt.kind === 'hostKey'
        ? { kind: 'hostKey' as const, decision: 'acceptOnce' as const }
        : { kind: 'secret' as const, value: 'pw', remember: false };
    void core.prompts.respond({ promptId: prompt.promptId, response });
  });
  try {
    await core.connections.open({ id });
  } finally {
    off();
  }
  return id;
}
