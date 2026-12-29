import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { ObjectRef } from '@suite/contracts';
import { sqliteDescriptor } from '@suite/driver-sqlite';
import { afterEach, describe, expect, it } from 'vitest';

import { savedGrantsOf } from '#core/files';
import { silentLogger } from '#core/index';
import { runtimeInternals } from '#core/runtime/internals';
import { runCollecting } from '#core/runtime/table/statements';
import { setupQuery } from '../query/setup';

// Hunt 8 F3: a SQLite rebuild (structure.apply) that fails part-way, here on the foreign-key check before its COMMIT,
// must not leave `browse` inside its transaction with foreign keys off. That locked the file for every other client,
// failed each later grid save with "cannot start a transaction within a transaction", and, once something ended the
// transaction, let grid deletes skip their ON DELETE CASCADE.

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

const table = (name: string): ObjectRef => ({
  connectionId: 'conn-1',
  database: null,
  schema: null,
  name,
  kind: 'table',
});

async function setup() {
  const folder = mkdtempSync(path.join(tmpdir(), 'suite-rebuild-'));
  folders.push(folder);
  const file = path.join(folder, 'shop.db');
  writeFileSync(file, '');
  const t = await setupQuery({
    config: { engine: 'sqlite', file, host: null, port: null, database: null, user: null },
    descriptor: () => sqliteDescriptor,
    beforeOpen: (store) =>
      savedGrantsOf({
        store,
        paths: { dataDir: folder, tempDir: folder, logsDir: folder },
        logger: silentLogger,
      }).grant('database', [file]),
  });
  await t.runToEnd(
    [
      'CREATE TABLE p (id INTEGER PRIMARY KEY, email TEXT)',
      'CREATE TABLE c (id INTEGER PRIMARY KEY, pid INTEGER REFERENCES p (id) ON DELETE CASCADE)',
      'CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER REFERENCES p (id))',
      'CREATE TABLE big (id INTEGER PRIMARY KEY, label TEXT)',
      "INSERT INTO p VALUES (1, 'a@x')",
      'INSERT INTO c VALUES (1, 1), (2, 1)',
      "INSERT INTO big VALUES (1, 'row 1')",
      // An orphan another program left with its foreign keys off: the rebuild's check refuses it.
      'PRAGMA foreign_keys = OFF',
      'INSERT INTO orders VALUES (99, 999)',
      'PRAGMA foreign_keys = ON',
    ].join(';\n'),
  );
  const internals = runtimeInternals(t.runtime);
  const browse = await internals.connections.session('conn-1', 'browse');
  const read = async (sql: string) => (await runCollecting(browse, sql, 'app')).rows;
  return { ...t, internals, browse, read };
}

describe('a failed SQLite rebuild', () => {
  it('rolls back, turns foreign keys back on, and leaves the next grid save working', async () => {
    const t = await setup();
    // Adding a CHECK needs a rebuild of big.
    await expect(
      t.internals.structure.apply('conn-1', null, {
        kind: 'alterTable',
        ref: table('big'),
        changes: [{ kind: 'addCheck', name: 'label_set', expression: 'label IS NOT NULL' }],
      }),
    ).rejects.toMatchObject({ code: 'QUERY_ERROR', data: { executedStatements: 0 } });

    expect(t.browse.state().transaction).toBe('idle');
    expect(await t.read('PRAGMA foreign_keys')).toEqual([[1]]);
    // Nothing of the rebuild stayed: big is the table it was, with its row.
    expect(await t.read("SELECT name FROM sqlite_master WHERE name LIKE '%big'")).toEqual([['big']]);
    expect(await t.read('SELECT label FROM big')).toEqual([['row 1']]);

    // The user fixes the orphan; a grid delete of the parent then cascades to its children.
    await t.runToEnd('DELETE FROM orders WHERE id = 99');
    await expect(
      t.internals.edits.commit(table('p'), [{ op: 'delete', key: { id: 1 } }]),
    ).resolves.toMatchObject({
      status: 'applied',
    });
    expect(await t.read('SELECT count(*) FROM c')).toEqual([[0]]);
  });
});
