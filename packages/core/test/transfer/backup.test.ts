import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import type { BackupOptions, RestoreOptions } from '@suite/contracts';
import Database from 'better-sqlite3';
import { describe, expect, it, vi } from 'vitest';

import { createDriverRegistry } from '#core/server/drivers';
import type { CoreServices } from '#core/services';
import { startBackup } from '#core/transfer/backup';
import { startRestore } from '#core/transfer/restore';
import { chooseTool, toolStatuses } from '#core/transfer/tools/status';
import { setupTransfer, type TransferSetup } from './setup';

// Backup and restore as jobs (WP 2.5 item 5, acceptance criteria 6 and 7), on SQLite; the engines' tools run in the
// integration tests.

const BACKUP: BackupOptions = {
  format: 'plain',
  schemaOnly: false,
  dataOnly: false,
  includeTables: [],
  excludeTables: [],
  noOwner: false,
  noPrivileges: false,
  singleTransaction: true,
  routines: false,
  triggers: true,
  events: false,
  extraArgs: [],
};
const RESTORE: RestoreOptions = { clean: false, createDatabase: false, stopOnError: true, extraArgs: [] };

function rows(file: string, sql: string): unknown[] {
  const db = new Database(file, { readonly: true });
  try {
    return db.prepare(sql).all();
  } finally {
    db.close();
  }
}

const DATA = `CREATE TABLE t (n INTEGER, s TEXT); INSERT INTO t VALUES (1, 'one'), (2, 'two');`;

describe('transfer.tools', () => {
  it('lists no tools for SQLite (its backup is built in)', async () => {
    const t = setupTransfer();
    expect(await toolStatuses(t.core.services, 'conn-1', { windowId: null })).toEqual([]);
  });

  it("reports each Postgres tool's path and version from transfer.toolPaths", async () => {
    const t = setupTransfer({ config: { engine: 'postgres', id: 'conn-1', file: null } });
    const fake = path.join(t.dir, 'pg_dump');
    writeFileSync(fake, '#!/bin/sh\necho "pg_dump (PostgreSQL) 16.4"\n', { mode: 0o755 });
    t.core.services.store.settings.set('transfer.toolPaths', { pg_dump: fake });
    const statuses = await toolStatuses(
      t.core.services,
      'conn-1',
      { windowId: null },
      { pathEnv: '', platform: 'linux' },
    );
    expect(statuses.map((s) => s.name)).toEqual(['pg_dump', 'pg_restore', 'psql']);
    expect(statuses[0]).toEqual({
      name: 'pg_dump',
      path: fake,
      version: 'pg_dump (PostgreSQL) 16.4',
      // The connection isn't open, so the server's version is unknown.
      compatible: null,
    });
    expect(statuses[1]).toMatchObject({ name: 'pg_restore', compatible: null });
  });

  // ROB-108: MySQL 9 clients can't sign in to MariaDB accounts, which use mysql_native_password by default.
  it("reports MySQL 9's mysqldump and mysql unsuitable for MariaDB, and never chooses them", async () => {
    const t = setupTransfer({ config: { engine: 'mariadb', id: 'conn-1', file: null } });
    const fake = (name: string, version: string): string => {
      const file = path.join(t.dir, name);
      writeFileSync(file, `#!/bin/sh\necho "${version}"\n`, { mode: 0o755 });
      return file;
    };
    const toolPaths = {
      mysqldump: fake('mysqldump', 'mysqldump  Ver 9.3.0 for macos14.7 on arm64 (Homebrew)'),
      mysql: fake('mysql', 'mysql  Ver 9.3.0 for macos14.7 on arm64 (Homebrew)'),
    };
    t.core.services.store.settings.set('transfer.toolPaths', toolPaths);
    const statuses = await toolStatuses(
      t.core.services,
      'conn-1',
      { windowId: null },
      { pathEnv: '', platform: 'linux' },
    );
    expect(statuses.map((s) => s.name)).toEqual(['mariadb-dump', 'mysqldump', 'mariadb', 'mysql']);
    for (const name of ['mysqldump', 'mysql'] as const)
      expect(statuses.find((s) => s.name === name)).toEqual({
        name,
        path: toolPaths[name],
        version: `${name}  Ver 9.3.0 for macos14.7 on arm64 (Homebrew)`,
        compatible: false,
        note:
          `${name} 9 is MySQL's client, which can't sign in to MariaDB; install MariaDB's client tools ` +
          '(brew install mariadb on macOS), or set its path in Settings → Import and export.',
      });
    await expect(
      chooseTool(t.core.services, 'conn-1', ['mysqldump'], 'dumpTool', { windowId: null }),
    ).rejects.toMatchObject({
      code: 'TOOL_FAILED',
      message: statuses.find((s) => s.name === 'mysqldump')?.note,
    });

    // MariaDB's own build of mysql, as its packages install it, suits.
    t.core.services.store.settings.set('transfer.toolPaths', {
      mysql: fake('mysql', 'mysql from 11.8.2-MariaDB, client 15.2 for linux-systemd (x86_64)'),
    });
    expect(await chooseTool(t.core.services, 'conn-1', ['mysql'], 'restoreTool', { windowId: null })).toEqual(
      {
        name: 'mysql',
        path: path.join(t.dir, 'mysql'),
        version: 'mysql from 11.8.2-MariaDB, client 15.2 for linux-systemd (x86_64)',
      },
    );
  });
});

describe('SQLite backup', () => {
  it('copies the database while the connection has it open, with progress in bytes', async () => {
    const t = setupTransfer({ init: DATA });
    await t.core.services.connections.open('conn-1', t.origin);
    const target = path.join(t.dir, 'backup.db');
    const { jobId } = await startBackup(
      t.core.services,
      { connectionId: 'conn-1', database: null, filePath: target, options: BACKUP },
      t.origin,
    );
    const done = await t.finished(jobId);
    expect(done).toMatchObject({ status: 'ok', outputPath: target });
    expect(rows(target, 'SELECT * FROM t ORDER BY n')).toEqual([
      { n: 1, s: 'one' },
      { n: 2, s: 'two' },
    ]);
    const info = t.core.services.jobs.list()[0];
    expect(info).toMatchObject({ kind: 'backup', unit: 'bytes' });
    expect(info?.processed).toBeGreaterThan(0);
    expect(info?.processed).toBe(info?.total);
  });

  it('stops within 2 s on cancel and leaves no partial file', async () => {
    const t = setupTransfer({
      init: `CREATE TABLE big (s TEXT);
        WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 200000)
        INSERT INTO big SELECT printf('%.500c', 'x') FROM n;`,
    });
    const target = path.join(t.dir, 'backup.db');
    const { jobId } = await startBackup(
      t.core.services,
      { connectionId: 'conn-1', database: null, filePath: target, options: BACKUP },
      t.origin,
    );
    await vi.waitFor(() => expect(t.core.services.jobs.list()[0]?.processed).toBeGreaterThan(0), {
      timeout: 10_000,
      interval: 5,
    });
    const at = Date.now();
    t.core.services.jobs.cancel(jobId);
    const done = await t.finished(jobId);
    expect(Date.now() - at).toBeLessThan(2000);
    // A backup that completed before the cancel landed is reported ok; otherwise nothing is left behind.
    if (done.status === 'cancelled') expect(existsSync(target)).toBe(false);
    else expect(done.status).toBe('ok');
    await vi.waitFor(() => expect(readdirSync(t.dir).filter((f) => f.endsWith('.part'))).toEqual([]));
  }, 30_000);

  it('fails with IO_ERROR before starting when the folder does not exist', async () => {
    const t = setupTransfer({ init: DATA });
    await expect(
      startBackup(
        t.core.services,
        { connectionId: 'conn-1', database: null, filePath: path.join(t.dir, 'no', 'b.db'), options: BACKUP },
        t.origin,
      ),
    ).rejects.toMatchObject({ code: 'IO_ERROR' });
  });
});

describe('SQLite restore', () => {
  function backupFile(dir: string): string {
    const file = path.join(dir, 'backup.db');
    const db = new Database(file);
    db.exec(`CREATE TABLE t (n INTEGER, s TEXT); INSERT INTO t VALUES (9, 'restored');`);
    db.close();
    return file;
  }

  it('replaces the file when no session uses it, after confirming', async () => {
    const t = setupTransfer({ init: DATA });
    const file = backupFile(t.dir);
    const first = await startRestore(
      t.core.services,
      { connectionId: 'conn-1', database: null, filePath: file, options: RESTORE },
      t.origin,
    );
    if (!('status' in first)) throw new Error('expected a confirmation');
    expect(first.statements).toHaveLength(1);
    expect(first.statements[0]?.sql).toContain(t.dbFile);
    expect(first.statements[0]?.sql).toContain(file);
    expect(first.statements[0]?.classification).toMatchObject({ kind: 'write', destructive: true });
    const second = await startRestore(
      t.core.services,
      {
        connectionId: 'conn-1',
        database: null,
        filePath: file,
        options: RESTORE,
        confirmationToken: first.token,
      },
      t.origin,
    );
    if (!('jobId' in second)) throw new Error('expected a job');
    expect((await t.finished(second.jobId)).status).toBe('ok');
    expect(rows(t.dbFile, 'SELECT * FROM t')).toEqual([{ n: 9, s: 'restored' }]);
    expect(readdirSync(t.dir).filter((f) => f.endsWith('.part'))).toEqual([]);
  });

  it('refuses while the connection is open', async () => {
    const t = setupTransfer({ init: DATA });
    await t.core.services.connections.open('conn-1', t.origin);
    await expect(
      startRestore(
        t.core.services,
        { connectionId: 'conn-1', database: null, filePath: backupFile(t.dir), options: RESTORE },
        t.origin,
      ),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('refuses a file that is not a SQLite database, leaving the target alone', async () => {
    const t = setupTransfer({ init: DATA, config: { safeMode: 'off' } });
    const bogus = path.join(t.dir, 'bogus.db');
    writeFileSync(bogus, 'not a database at all, just text that is long enough to look like a header');
    const started = await startRestore(
      t.core.services,
      { connectionId: 'conn-1', database: null, filePath: bogus, options: RESTORE },
      t.origin,
    );
    if (!('jobId' in started)) throw new Error('expected a job');
    expect(await t.finished(started.jobId)).toMatchObject({
      status: 'error',
      error: { code: 'INVALID_INPUT' },
    });
    expect(rows(t.dbFile, 'SELECT count(*) AS n FROM t')).toEqual([{ n: 2 }]);
    expect(existsSync(t.dbFile)).toBe(true);
  });

  it('is rejected at the readOnly level', async () => {
    const t = setupTransfer({ init: DATA, config: { safeMode: 'readOnly' } });
    await expect(
      startRestore(
        t.core.services,
        { connectionId: 'conn-1', database: null, filePath: backupFile(t.dir), options: RESTORE },
        t.origin,
      ),
    ).rejects.toMatchObject({ code: 'READ_ONLY_VIOLATION' });
  });

  it('fails with IO_ERROR for a missing backup file', async () => {
    const t = setupTransfer({ init: DATA });
    await expect(
      startRestore(
        t.core.services,
        {
          connectionId: 'conn-1',
          database: null,
          filePath: path.join(t.dir, 'missing.db'),
          options: RESTORE,
        },
        t.origin,
      ),
    ).rejects.toMatchObject({ code: 'IO_ERROR' });
  });
});

// ROB-138: whether a connection opens a database file decides the grant check; only SQLite takes SQLite's own backup
// and restore. A file-based engine without one of its own is UNSUPPORTED.
describe('another engine that opens a database file', () => {
  /**
   * The core's services with SQLite's driver also registered as engine `duckdb`: its form has a file field. It claims
   * no URL scheme or file extension, since the registry routes each to one driver only (WP 5.1, review of #482).
   */
  function withFileEngine(t: TransferSetup): CoreServices {
    const sqlite = t.core.services.drivers.get('sqlite');
    const duckdb = {
      ...sqlite,
      info: { ...sqlite.info, engine: 'duckdb', urlSchemes: [], fileExtensions: [] },
    };
    return { ...t.core.services, drivers: createDriverRegistry([sqlite, duckdb]) };
  }
  const backup = (services: CoreServices, t: TransferSetup) =>
    startBackup(
      services,
      { connectionId: 'conn-1', database: null, filePath: path.join(t.dir, 'backup.db'), options: BACKUP },
      t.origin,
    );
  const restore = (services: CoreServices, t: TransferSetup, filePath: string) =>
    startRestore(services, { connectionId: 'conn-1', database: null, filePath, options: RESTORE }, t.origin);

  it('has its file checked against the grants', async () => {
    const t = setupTransfer({ config: { engine: 'duckdb', file: '/elsewhere/other.duckdb' } });
    const services = withFileEngine(t);
    const notChosen = { code: 'INVALID_INPUT', data: { reason: 'notChosen' } };
    await expect(backup(services, t)).rejects.toMatchObject(notChosen);
    await expect(restore(services, t, t.dbFile)).rejects.toMatchObject(notChosen);
  });

  it("never reaches SQLite's backup or restore, even with its file granted", async () => {
    const t = setupTransfer({ init: DATA, config: { engine: 'duckdb' } });
    const services = withFileEngine(t);
    const source = path.join(t.dir, 'source.db');
    writeFileSync(source, 'a backup');
    await expect(backup(services, t)).rejects.toMatchObject({
      code: 'UNSUPPORTED',
      message: 'Backup is not available for duckdb',
    });
    await expect(restore(services, t, source)).rejects.toMatchObject({
      code: 'UNSUPPORTED',
      message: 'Restore is not available for duckdb',
    });
    expect(services.jobs.list()).toEqual([]);
    expect(existsSync(path.join(t.dir, 'backup.db'))).toBe(false);
    expect(rows(t.dbFile, 'SELECT count(*) AS n FROM t')).toEqual([{ n: 2 }]);
  });
});
