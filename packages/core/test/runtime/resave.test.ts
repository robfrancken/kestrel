import path from 'node:path';

import type { ConnectionDraft } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { setupTransfer } from '../transfer/setup';

// ROB-135: the e2e safety specs save a SQLite connection the user picked the file for, then save it again with other
// safety settings, as the form does. A grant belongs to the file the user chose, not to the record (ROB-121), so a
// second save keeps it and the next open needs no new pick. A file never chosen fails the open at once, with the
// error the app shows, rather than waiting for a pick.

/** The form's draft of a SQLite connection on `file`. */
const sqliteDraft = (file: string, fields: Partial<ConnectionDraft> = {}): ConnectionDraft => ({
  name: 'Local',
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
  ...fields,
});

describe('a SQLite connection saved again', () => {
  it('opens with the grant its file already has', async () => {
    const { client, dbFile } = setupTransfer({ init: 'CREATE TABLE t (id INTEGER)' });
    for (const environment of ['production', 'staging'] as const)
      await client.connections.save({
        draft: sqliteDraft(dbFile, { id: 'conn-1', environment, safeMode: 'default' }),
      });
    await expect(client.connections.open({ id: 'conn-1' })).resolves.toMatchObject({
      connectionId: 'conn-1',
      engine: 'sqlite',
    });
  });

  it('on a file never chosen, fails the open with notChosen', async () => {
    const { client, dir } = setupTransfer();
    const other = await client.connections.save({ draft: sqliteDraft(path.join(dir, 'other.sqlite')) });
    await expect(client.connections.open({ id: other.id })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'notChosen' },
    });
  });
});
