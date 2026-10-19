import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { withBrand } from '@suite/brand';
import type { BackupOptions, CsvImportOptions, ObjectRef, RestoreOptions } from '@suite/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { pathGrantsOf, savedGrantsOf } from '#core/files';
import { setupTransfer, type TransferSetup } from './setup';

// ROB-99: transfer.* touch only what the user chose in a dialog with `grant`: export and backup write the save
// dialog's path (export of several tables: the directory dialog's folder), CSV preview and import, Run SQL file and
// restore read the open dialog's file. A path the user never chose, or chose for something else, is refused before any
// job starts, and nothing is read or written.

let t: TransferSetup;
let work: string;
beforeEach(() => {
  t = setupTransfer({
    init: "create table people (id integer primary key, name text); insert into people values (1, 'Ada');",
  });
  work = realpathSync(mkdtempSync(path.join(tmpdir(), 'transfer-grants-')));
});
afterEach(() => {
  rmSync(work, { recursive: true, force: true });
});

const at = (...names: string[]) => path.join(work, ...names);
const notChosen = { code: 'INVALID_INPUT', data: { reason: 'notChosen' } };
const people: ObjectRef = {
  connectionId: 'conn-1',
  database: null,
  schema: null,
  name: 'people',
  kind: 'table',
};
const conn = { connectionId: 'conn-1', database: null };
const CSV: CsvImportOptions = {
  encoding: 'auto',
  delimiter: 'auto',
  quote: '"',
  header: 'auto',
  nullText: '',
  emptyAsNull: false,
  trim: false,
  useTransaction: true,
  onError: 'abort',
  batchRows: 500,
};
const BACKUP: BackupOptions = {
  format: 'plain',
  schemaOnly: false,
  dataOnly: false,
  includeTables: [],
  excludeTables: [],
  noOwner: false,
  noPrivileges: false,
  singleTransaction: false,
  routines: false,
  triggers: false,
  events: false,
  extraArgs: [],
};
const RESTORE: RestoreOptions = { clean: false, createDatabase: false, stopOnError: true, extraArgs: [] };

const exportTable = (filePath: string) =>
  t.client.transfer.export({
    source: { kind: 'table', ref: people, filters: null, sort: [] },
    format: 'csv',
    options: {},
    filePath,
  });
const exportTables = (filePath: string) =>
  t.client.transfer.export({
    source: { kind: 'tables', refs: [people] },
    format: 'csv',
    options: {},
    filePath,
  });
const importCsv = (filePath: string) =>
  t.client.transfer.importCsv({
    filePath,
    target: { kind: 'existing', ref: people },
    mapping: [{ source: 0, target: 'name' }],
    options: CSV,
  });

describe('transfer.* paths', () => {
  it('refuses paths the user never chose, and reads or writes none of them', async () => {
    writeFileSync(at('secret.csv'), 'token\nhunter2\n');
    writeFileSync(at('secret.sql'), 'drop table people;\n');
    writeFileSync(at('backup.db'), readFileSync(t.dbFile));
    mkdirSync(at('exports'));
    await expect(exportTable(at('out.csv'))).rejects.toMatchObject(notChosen);
    await expect(exportTables(at('exports'))).rejects.toMatchObject(notChosen);
    await expect(
      t.client.transfer.backup({ ...conn, filePath: at('new.db'), options: BACKUP }),
    ).rejects.toMatchObject(notChosen);
    await expect(
      t.client.transfer.csvPreview({ filePath: at('secret.csv'), targetEngine: 'sqlite' }),
    ).rejects.toMatchObject(notChosen);
    await expect(importCsv(at('secret.csv'))).rejects.toMatchObject(notChosen);
    await expect(
      t.client.transfer.runSqlFile({ ...conn, filePath: at('secret.sql'), stopOnError: true }),
    ).rejects.toMatchObject(notChosen);
    await expect(
      t.client.transfer.restore({ ...conn, filePath: at('backup.db'), options: RESTORE }),
    ).rejects.toMatchObject(notChosen);
    expect(existsSync(at('out.csv'))).toBe(false);
    expect(existsSync(at('exports', 'people.csv'))).toBe(false);
    expect(existsSync(at('new.db'))).toBe(false);
    expect(existsSync(at('secret.csv.errors.csv'))).toBe(false);
    expect(t.core.services.jobs.list()).toEqual([]);
  });

  it('writes only where the user chose to write: a file chosen to read is never overwritten', async () => {
    writeFileSync(at('people.csv'), 'name\nGrace\n');
    await pathGrantsOf(t.core.services).grant('read', [at('people.csv')]);
    await expect(exportTable(at('people.csv'))).rejects.toMatchObject(notChosen);
    await expect(
      t.client.transfer.backup({ ...conn, filePath: at('people.csv'), options: BACKUP }),
    ).rejects.toMatchObject(notChosen);
    expect(readFileSync(at('people.csv'), 'utf8')).toBe('name\nGrace\n');
  });

  it('exports to the path chosen in the save dialog and the folder chosen in the directory dialog', async () => {
    mkdirSync(at('exports'));
    await pathGrantsOf(t.core.services).grant('write', [at('out.csv')]);
    await pathGrantsOf(t.core.services).grant('folder', [at('exports')]);
    const single = await exportTable(at('out.csv'));
    expect(await t.finished(single.jobId)).toMatchObject({ status: 'ok', outputPath: at('out.csv') });
    expect(readFileSync(at('out.csv'), 'utf8')).toContain('Ada');
    const several = await exportTables(at('exports'));
    expect(await t.finished(several.jobId)).toMatchObject({ status: 'ok' });
    expect(readFileSync(at('exports', 'people.csv'), 'utf8')).toContain('Ada');
    // A folder chosen for an export of several tables doesn't take a single file.
    await expect(exportTable(at('exports', 'one.csv'))).rejects.toMatchObject(notChosen);
  });

  it("never replaces a file in the folder chosen for several tables, but replaces the save dialog's file", async () => {
    mkdirSync(at('project'));
    writeFileSync(at('project', 'people.csv'), 'mine\n');
    writeFileSync(at('out.csv'), 'old\n');
    await pathGrantsOf(t.core.services).grant('folder', [at('project')]);
    await pathGrantsOf(t.core.services).grant('write', [at('out.csv')]);
    const several = await exportTables(at('project'));
    expect(await t.finished(several.jobId)).toMatchObject({ status: 'ok' });
    expect(readFileSync(at('project', 'people.csv'), 'utf8')).toBe('mine\n');
    expect(readFileSync(at('project', 'people-2.csv'), 'utf8')).toContain('Ada');
    // The save dialog asked the user about replacing the file.
    const single = await exportTable(at('out.csv'));
    expect(await t.finished(single.jobId)).toMatchObject({ status: 'ok' });
    expect(readFileSync(at('out.csv'), 'utf8')).toContain('Ada');
  });

  it('backs up to the path chosen in the save dialog', async () => {
    await pathGrantsOf(t.core.services).grant('write', [at('new.db')]);
    const { jobId } = await t.client.transfer.backup({ ...conn, filePath: at('new.db'), options: BACKUP });
    expect(await t.finished(jobId)).toMatchObject({ status: 'ok', outputPath: at('new.db') });
  });

  it('previews, imports, runs and restores the file chosen in the open dialog', async () => {
    writeFileSync(at('people.csv'), 'name\nGrace\n');
    writeFileSync(at('more.sql'), "insert into people (name) values ('Edsger');\n");
    writeFileSync(at('backup.db'), readFileSync(t.dbFile));
    await pathGrantsOf(t.core.services).grant('read', [at('people.csv'), at('more.sql')]);
    // ROB-121: a SQLite target's backup is itself a database file.
    await savedGrantsOf(t.core.services).grant('database', [at('backup.db')]);
    // Replacing the database asks first (and only while the connection is closed, so before the others open it).
    const restored = await t.client.transfer.restore({
      ...conn,
      filePath: at('backup.db'),
      options: RESTORE,
    });
    expect(restored).toMatchObject({ status: 'needsConfirmation' });
    const preview = await t.client.transfer.csvPreview({
      filePath: at('people.csv'),
      targetEngine: 'sqlite',
    });
    expect(preview.sample).toEqual([['Grace']]);
    const imported = await importCsv(at('people.csv'));
    expect('jobId' in imported || 'status' in imported).toBe(true);
    const ran = await t.client.transfer.runSqlFile({ ...conn, filePath: at('more.sql'), stopOnError: true });
    expect('jobId' in ran || 'status' in ran).toBe(true);
  });
});

// ROB-121: SQLite backup and restore touch the connection's file only where the user chose it as a database, and a
// SQLite target's backup is a database file too, so restoring it needs a `database` grant: a file chosen to read, or
// to import connections from, can't replace the connection's database.
describe('SQLite backup and restore', () => {
  const restore = (filePath: string) => t.client.transfer.restore({ ...conn, filePath, options: RESTORE });

  it('SQLite backup and restore refuse an ungranted connection file', async () => {
    const { store } = t.core.services;
    for (const grant of store.savedPathGrants.all()) store.savedPathGrants.remove(grant.kind, grant.path);
    writeFileSync(at('backup.db'), readFileSync(t.dbFile));
    await pathGrantsOf(t.core.services).grant('write', [at('new.db')]);
    await savedGrantsOf(t.core.services).grant('database', [at('backup.db')]);
    const unchosen = { ...notChosen, message: withBrand("data.db wasn't chosen in {brand}") };
    await expect(
      t.client.transfer.backup({ ...conn, filePath: at('new.db'), options: BACKUP }),
    ).rejects.toMatchObject(unchosen);
    await expect(restore(at('backup.db'))).rejects.toMatchObject(unchosen);
    expect(existsSync(at('new.db'))).toBe(false);
    expect(t.core.services.jobs.list()).toEqual([]);
  });

  it('transfer.restore to a SQLite target requires a database grant for the backup', async () => {
    writeFileSync(at('backup.db'), readFileSync(t.dbFile));
    await pathGrantsOf(t.core.services).grant('read', [at('backup.db')]);
    await expect(restore(at('backup.db'))).rejects.toMatchObject({
      ...notChosen,
      message: withBrand("backup.db wasn't chosen in {brand}"),
      hint: 'Choose the backup file again in the Restore dialog',
    });
    await savedGrantsOf(t.core.services).grant('database', [at('backup.db')]);
    expect(await restore(at('backup.db'))).toMatchObject({ status: 'needsConfirmation' });
  });

  it('refuses to back up or restore a SQLite connection with no database file, touching nothing', async () => {
    // `:memory:` and '' name no file: a restore would write and delete beside the core's working folder.
    writeFileSync(at('backup.db'), readFileSync(t.dbFile));
    await savedGrantsOf(t.core.services).grant('database', [at('backup.db')]);
    await pathGrantsOf(t.core.services).grant('write', [at('new.db')]);
    for (const file of [':memory:', '']) {
      const { store, jobs } = t.core.services;
      store.connections.save({ ...store.connections.get('conn-1')!, file });
      const none = { code: 'INVALID_INPUT', message: 'Local has no database file' };
      await expect(
        t.client.transfer.backup({ ...conn, filePath: at('new.db'), options: BACKUP }),
      ).rejects.toMatchObject(none);
      await expect(restore(at('backup.db'))).rejects.toMatchObject(none);
      expect(jobs.list()).toEqual([]);
    }
    expect(existsSync(at('new.db'))).toBe(false);
    expect(existsSync(path.resolve(':memory:'))).toBe(false);
  });

  it("a read grant for Beekeeper's file can't be restored", async () => {
    // #102: Beekeeper's app.db, chosen in Import from other tools, is a SQLite database of other connections.
    writeFileSync(at('app.db'), readFileSync(t.dbFile));
    await pathGrantsOf(t.core.services).grant('import', [at('app.db')]);
    await expect(restore(at('app.db'))).rejects.toMatchObject(notChosen);
    await expect(
      t.client.transfer.csvPreview({ filePath: at('app.db'), targetEngine: 'sqlite' }),
    ).rejects.toMatchObject(notChosen);
    await pathGrantsOf(t.core.services).grant('read', [at('app.db')]);
    await expect(restore(at('app.db'))).rejects.toMatchObject(notChosen);
    expect(t.core.services.jobs.list()).toEqual([]);
  });
});
