import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { CsvImportOptions, EnvironmentTag, SafeModeLevel } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { afterAll, expect } from 'vitest';

import { contract, nextEvent } from './_harness';
import { openSqlite, sqliteConnection, withItems } from './_harness/live';

// transfer.* and the jobs they start (spec 02 §5.19). Owner: WP 2.5. Cases run on a SQLite connection on both targets;
// files are real (the core reads them, the mock simulates). Acceptance criterion 7: on production, importing, running a
// SQL file and restoring need a confirmation; at readOnly they are rejected. Every path is one the user chose in a dialog
// with `grant` (ROB-99): the core refuses any other, the mock has no grants.

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function scratch(): string {
  // Its real path: the core hands the jobs the real path the user chose (macOS: /var is /private/var).
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'suite-contract-transfer-')));
  dirs.push(dir);
  return dir;
}

/** Sets a saved connection's environment and safe mode (both targets read them on every check). */
async function setSafety(
  core: CoreClient,
  id: string,
  environment: EnvironmentTag,
  safeMode: SafeModeLevel | 'default',
) {
  const config = await core.connections.get({ id });
  const { order: _order, storedSecrets: _s, createdAt: _c, updatedAt: _u, lastUsedAt: _l, ...draft } = config;
  void [_order, _s, _c, _u, _l];
  await core.connections.save({ draft: { ...draft, environment, safeMode } });
}

/** The mock's sample CSV, written for real so both targets read the same file. */
function peopleCsv(dir: string): string {
  const file = path.join(dir, 'people.csv');
  const lines = ['id,name,email,signed_up'];
  for (let i = 1; i <= 20; i++)
    lines.push(`${i},Person ${i},person${i}@example.com,2026-0${((i - 1) % 9) + 1}-15`);
  writeFileSync(file, `${lines.join('\n')}\n`);
  return file;
}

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

const RESTORE = { clean: false, createDatabase: false, stopOnError: true, extraArgs: [] };

contract('transfer', ({ test }) => {
  test(
    'exports a table as a job that reports progress and finishes with the file',
    async ({ core, target, chooseFiles }) => {
      const { ref } = await withItems(core, target, 3);
      const filePath = path.join(scratch(), 'items.csv');
      await chooseFiles([filePath], 'write');
      const finished = nextEvent(core, 'job.finished', 8000);
      const { jobId } = await core.transfer.export({
        source: { kind: 'table', ref, filters: null, sort: [] },
        format: 'csv',
        options: { header: true },
        filePath,
      });
      expect(await finished).toMatchObject({ jobId, status: 'ok', error: null, outputPath: filePath });
      expect((await core.jobs.list()).find((j) => j.jobId === jobId)).toMatchObject({
        kind: 'export',
        status: 'ok',
        unit: 'rows',
      });
    },
    { timeout: 15_000 },
  );

  test('previews a CSV file: format, header, columns and the first rows', async ({ core, chooseFiles }) => {
    const filePath = peopleCsv(scratch());
    await chooseFiles([filePath], 'read');
    const preview = await core.transfer.csvPreview({ filePath, targetEngine: 'postgres' });
    expect(preview).toMatchObject({
      encoding: 'utf8',
      delimiter: ',',
      header: true,
      columns: ['id', 'name', 'email', 'signed_up'],
    });
    expect(preview.sample[0]).toEqual(['1', 'Person 1', 'person1@example.com', '2026-01-15']);
    expect(preview.inferred).toEqual([
      { name: 'id', dataType: 'integer' },
      { name: 'name', dataType: 'text' },
      { name: 'email', dataType: 'text' },
      { name: 'signed_up', dataType: 'date' },
    ]);
  });

  test('importing a CSV on production needs a confirmation, and runs with its token', async ({
    core,
    target,
    chooseFiles,
  }) => {
    const { connectionId, ref } = await withItems(core, target, 0);
    await setSafety(core, connectionId, 'production', 'default');
    const file = path.join(scratch(), 'labels.csv');
    writeFileSync(file, 'label\nfirst\nsecond\n');
    await chooseFiles([file], 'read');
    const params = {
      filePath: file,
      target: { kind: 'existing' as const, ref },
      mapping: [{ source: 0, target: 'label' }],
      options: CSV,
    };
    const first = await core.transfer.importCsv(params);
    if (!('status' in first)) throw new Error('expected a confirmation');
    expect(first).toMatchObject({ status: 'needsConfirmation', environment: 'production' });
    const second = await core.transfer.importCsv({ ...params, confirmationToken: first.token });
    expect(second).toEqual({ jobId: expect.any(String) as string });
  });

  test('importing a CSV at readOnly is rejected', async ({ core, target, chooseFiles }) => {
    const { connectionId, ref } = await withItems(core, target, 0);
    await setSafety(core, connectionId, 'development', 'readOnly');
    const file = path.join(scratch(), 'labels.csv');
    writeFileSync(file, 'label\nfirst\n');
    await chooseFiles([file], 'read');
    await expect(
      core.transfer.importCsv({
        filePath: file,
        target: { kind: 'existing', ref },
        mapping: [{ source: 0, target: 'label' }],
        options: CSV,
      }),
    ).rejects.toMatchObject({ code: 'READ_ONLY_VIOLATION' });
  });

  test(
    'running a SQL file on production needs a confirmation; readOnly rejects it',
    async ({ core, target, chooseFiles }) => {
      const connectionId = await openSqlite(core, target);
      const file = path.join(scratch(), 'script.sql');
      writeFileSync(
        file,
        "CREATE TABLE IF NOT EXISTS imported_rows (id integer primary key, note text);\nINSERT INTO imported_rows (note) VALUES ('one');\n",
      );
      await chooseFiles([file], 'read');
      await setSafety(core, connectionId, 'production', 'default');
      const first = await core.transfer.runSqlFile({
        connectionId,
        database: null,
        filePath: file,
        stopOnError: true,
      });
      if (!('status' in first)) throw new Error('expected a confirmation');
      expect(first.statements.length).toBeGreaterThan(0);
      const finished = nextEvent(core, 'job.finished', 8000);
      const second = await core.transfer.runSqlFile({
        connectionId,
        database: null,
        filePath: file,
        stopOnError: true,
        confirmationToken: first.token,
      });
      if (!('jobId' in second)) throw new Error('expected a job');
      expect(await finished).toMatchObject({ jobId: second.jobId, status: 'ok' });

      await setSafety(core, connectionId, 'development', 'readOnly');
      await expect(
        core.transfer.runSqlFile({ connectionId, database: null, filePath: file, stopOnError: true }),
      ).rejects.toMatchObject({ code: 'READ_ONLY_VIOLATION' });
    },
    { timeout: 15_000 },
  );

  test('restoring SQLite on production needs a confirmation; readOnly rejects it', async ({
    core,
    target,
    chooseFiles,
  }) => {
    const connectionId = await sqliteConnection(core, target);
    const backup = path.join(scratch(), 'backup.sqlite');
    writeFileSync(backup, '');
    // A SQLite target's backup is a database file too (ROB-121).
    await chooseFiles([backup], 'database');
    await setSafety(core, connectionId, 'production', 'default');
    const first = await core.transfer.restore({
      connectionId,
      database: null,
      filePath: backup,
      options: RESTORE,
    });
    expect(first).toMatchObject({ status: 'needsConfirmation', environment: 'production' });
    await setSafety(core, connectionId, 'development', 'readOnly');
    await expect(
      core.transfer.restore({ connectionId, database: null, filePath: backup, options: RESTORE }),
    ).rejects.toMatchObject({ code: 'READ_ONLY_VIOLATION' });
  });

  test(
    'backs up SQLite with its built-in backup; it needs no tools',
    async ({ core, target, chooseFiles }) => {
      const connectionId = await openSqlite(core, target);
      expect(await core.transfer.tools({ connectionId })).toEqual([]);
      const filePath = path.join(scratch(), 'copy.sqlite');
      await chooseFiles([filePath], 'write');
      const finished = nextEvent(core, 'job.finished', 8000);
      const { jobId } = await core.transfer.backup({
        connectionId,
        database: null,
        filePath,
        options: {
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
        },
      });
      expect(await finished).toMatchObject({ jobId, status: 'ok', outputPath: filePath });
    },
    { timeout: 15_000 },
  );

  test(
    'cancelling a running job finishes it as cancelled',
    async ({ core, target, chooseFiles }) => {
      const connectionId = await openSqlite(core, target);
      const file = path.join(scratch(), 'long.sql');
      writeFileSync(
        file,
        `CREATE TABLE IF NOT EXISTS slow (n integer);\n${'INSERT INTO slow VALUES (1);\n'.repeat(200_000)}`,
      );
      await chooseFiles([file], 'read');
      const started = await core.transfer.runSqlFile({
        connectionId,
        database: null,
        filePath: file,
        stopOnError: true,
      });
      if (!('jobId' in started))
        throw new Error('expected a job (the connection is local with safe mode off)');
      const finished = nextEvent(core, 'job.finished', 5000);
      await core.jobs.cancel({ jobId: started.jobId });
      expect(await finished).toMatchObject({ jobId: started.jobId, status: 'cancelled', error: null });
      expect((await core.jobs.list()).find((j) => j.jobId === started.jobId)?.status).toBe('cancelled');
    },
    { timeout: 15_000 },
  );
  test('refuses paths the user never chose, or chose for something else, and writes none (core)', async ({
    core,
    target,
    chooseFiles,
  }) => {
    if (target !== 'core') return;
    const connectionId = await openSqlite(core, target);
    const { ref } = await withItems(core, target, 1);
    const dir = scratch();
    const [csv, out] = [peopleCsv(dir), path.join(dir, 'out.csv')];
    const notChosen = { code: 'INVALID_INPUT', data: { reason: 'notChosen' } };
    await expect(core.transfer.csvPreview({ filePath: csv, targetEngine: 'sqlite' })).rejects.toMatchObject(
      notChosen,
    );
    await expect(
      core.transfer.export({
        source: { kind: 'table', ref, filters: null, sort: [] },
        format: 'csv',
        options: {},
        filePath: out,
      }),
    ).rejects.toMatchObject(notChosen);
    // Picked to read is not picked to write, and the reverse.
    await chooseFiles([csv], 'read');
    await chooseFiles([out], 'write');
    await expect(
      core.transfer.export({
        source: { kind: 'table', ref, filters: null, sort: [] },
        format: 'csv',
        options: {},
        filePath: csv,
      }),
    ).rejects.toMatchObject(notChosen);
    await expect(
      core.transfer.runSqlFile({ connectionId, database: null, filePath: out, stopOnError: true }),
    ).rejects.toMatchObject(notChosen);
    expect(existsSync(out)).toBe(false);
  });
});
