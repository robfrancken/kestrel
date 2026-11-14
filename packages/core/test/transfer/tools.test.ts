import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { withBrand } from '@suite/brand';
import type { BackupOptions, RestoreOptions } from '@suite/contracts';
import Database from 'better-sqlite3';
import { describe, expect, it, vi } from 'vitest';

import { dumpToolFlags, mysqlDumpArgs } from '#core/transfer/backup/mysql';
import { pgConnectionArgs, pgDumpArgs } from '#core/transfer/backup/postgres';
import { backupSqlite } from '#core/transfer/backup/sqlite';
import { mysqlRestoreArgs } from '#core/transfer/restore/mysql';
import { isCustomDump, pgRestoreArgs, psqlArgs } from '#core/transfer/restore/postgres';
import {
  compatibility,
  commonLocations,
  locateTool,
  parseVersion,
  realFileSystem,
  serverMajor,
  type ToolFileSystem,
  type ToolSearch,
} from '#core/transfer/tools/detect';
import { runTool } from '#core/transfer/tools/run';
import { chooseTool, toolStatuses } from '#core/transfer/tools/status';
import { fakeMain } from '../runtime/fakes';
import { setupTransfer } from './setup';

// Backup and restore tools (WP 2.5 item 5): detection, versions, arguments, the runner, and SQLite's online backup.

// Every `--version` check the code under test starts, so a declined tool can be shown never to run.
vi.mock('node:child_process', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:child_process')>();
  return { ...real, execFile: vi.fn(real.execFile) };
});

function fakeFs(files: string[]): ToolFileSystem {
  const set = new Set(files);
  return {
    isFile: (p) => set.has(p),
    list: (dir) => {
      const prefix =
        dir.endsWith('/') || dir.endsWith('\\') ? dir : `${dir}${dir.includes('\\') ? '\\' : '/'}`;
      return [
        ...new Set(
          files.filter((f) => f.startsWith(prefix)).map((f) => f.slice(prefix.length).split(/[\\/]/)[0]!),
        ),
      ];
    },
  };
}

describe('locateTool', () => {
  const base = { toolPaths: {}, pathEnv: '/usr/bin:/bin', platform: 'darwin' as const };

  it('prefers the transfer.toolPaths setting', () => {
    const fs = fakeFs(['/custom/pg_dump', '/usr/bin/pg_dump']);
    expect(locateTool('pg_dump', { ...base, toolPaths: { pg_dump: '/custom/pg_dump' }, fs })).toBe(
      '/custom/pg_dump',
    );
  });

  it('ignores a configured path that does not exist, then searches PATH', () => {
    const fs = fakeFs(['/usr/bin/pg_dump']);
    expect(locateTool('pg_dump', { ...base, toolPaths: { pg_dump: '/gone/pg_dump' }, fs })).toBe(
      '/usr/bin/pg_dump',
    );
  });

  it('falls back to Postgres.app and Homebrew on macOS, newest version first', () => {
    const fs = fakeFs([
      '/Applications/Postgres.app/Contents/Versions/15/bin/pg_dump',
      '/Applications/Postgres.app/Contents/Versions/17/bin/pg_dump',
      '/opt/homebrew/opt/libpq/bin/psql',
    ]);
    expect(locateTool('pg_dump', { ...base, fs })).toBe(
      '/Applications/Postgres.app/Contents/Versions/17/bin/pg_dump',
    );
    expect(locateTool('psql', { ...base, fs })).toBe('/opt/homebrew/opt/libpq/bin/psql');
  });

  it('finds Postgres, MySQL and MariaDB installs on Windows', () => {
    const fs = fakeFs([
      'C:\\Program Files\\PostgreSQL\\16\\bin\\pg_dump.exe',
      'C:\\Program Files\\PostgreSQL\\9.6\\bin\\pg_dump.exe',
      'C:\\Program Files\\MySQL\\MySQL Server 8.4\\bin\\mysqldump.exe',
      'C:\\Program Files\\MariaDB 11.4\\bin\\mariadb-dump.exe',
    ]);
    const win = {
      toolPaths: {},
      pathEnv: '',
      platform: 'win32' as const,
      fs,
      programFiles: 'C:\\Program Files',
    };
    expect(locateTool('pg_dump', win)).toBe('C:\\Program Files\\PostgreSQL\\16\\bin\\pg_dump.exe');
    expect(locateTool('mysqldump', win)).toBe(
      'C:\\Program Files\\MySQL\\MySQL Server 8.4\\bin\\mysqldump.exe',
    );
    expect(locateTool('mariadb-dump', win)).toBe('C:\\Program Files\\MariaDB 11.4\\bin\\mariadb-dump.exe');
  });

  // ROB-108: Homebrew's mariadb conflicts with its mysql, so next to a MySQL client it stays unlinked in its keg.
  it("finds MariaDB's Homebrew kegs on macOS, the current one before a versioned one", () => {
    const fs = fakeFs([
      '/opt/homebrew/opt/mariadb@10.11/bin/mariadb-dump',
      '/opt/homebrew/opt/mariadb/bin/mariadb-dump',
      '/opt/homebrew/opt/mariadb@11.4/bin/mariadb',
      '/usr/local/opt/mariadb@10.6/bin/mariadb',
    ]);
    expect(locateTool('mariadb-dump', { ...base, fs })).toBe('/opt/homebrew/opt/mariadb/bin/mariadb-dump');
    expect(locateTool('mariadb', { ...base, fs })).toBe('/opt/homebrew/opt/mariadb@11.4/bin/mariadb');
    const intel = fakeFs([
      '/usr/local/opt/mariadb/bin/mariadb',
      '/usr/local/opt/mariadb@10.6/bin/mariadb-dump',
    ]);
    expect(locateTool('mariadb', { ...base, fs: intel })).toBe('/usr/local/opt/mariadb/bin/mariadb');
    expect(locateTool('mariadb-dump', { ...base, fs: intel })).toBe(
      '/usr/local/opt/mariadb@10.6/bin/mariadb-dump',
    );
  });

  it("finds MariaDB's client tools on Linux", () => {
    const fs = fakeFs(['/usr/bin/mariadb-dump', '/usr/bin/mariadb']);
    expect(locateTool('mariadb-dump', { ...base, platform: 'linux', pathEnv: '', fs })).toBe(
      '/usr/bin/mariadb-dump',
    );
    expect(locateTool('mariadb', { ...base, platform: 'linux', pathEnv: '', fs })).toBe('/usr/bin/mariadb');
  });

  it('finds the Debian layout on Linux', () => {
    const fs = fakeFs(['/usr/lib/postgresql/14/bin/pg_restore', '/usr/lib/postgresql/16/bin/pg_restore']);
    expect(locateTool('pg_restore', { ...base, platform: 'linux', pathEnv: '', fs })).toBe(
      '/usr/lib/postgresql/16/bin/pg_restore',
    );
  });

  it('returns null when the tool is nowhere', () => {
    expect(locateTool('pg_dump', { ...base, fs: fakeFs([]) })).toBeNull();
  });

  // ROB-121: only an absolute path is a configured program; anything else falls back, as a missing file does.
  it('ignores a configured path that is not absolute, then searches PATH', () => {
    const fs = fakeFs(['custom/pg_dump', '/usr/bin/pg_dump']);
    expect(locateTool('pg_dump', { ...base, toolPaths: { pg_dump: 'custom/pg_dump' }, fs })).toBe(
      '/usr/bin/pg_dump',
    );
  });

  it('never looks at a configured network path on Windows', () => {
    const fs = fakeFs(['C:\\Program Files\\PostgreSQL\\16\\bin\\pg_dump.exe']);
    const isFile = vi.spyOn(fs, 'isFile');
    const toolPaths = { pg_dump: '\\\\attacker\\share\\pg_dump.exe' };
    const win = { toolPaths, pathEnv: '', platform: 'win32' as const, fs, programFiles: 'C:\\Program Files' };
    expect(locateTool('pg_dump', win)).toBe('C:\\Program Files\\PostgreSQL\\16\\bin\\pg_dump.exe');
    expect(isFile.mock.calls.map(([file]) => file)).not.toContain(toolPaths.pg_dump);
  });

  it('lists macOS install locations', () => {
    expect(commonLocations('darwin', fakeFs([]))).toEqual(
      expect.arrayContaining(['/opt/homebrew/bin', '/usr/local/bin', '/opt/homebrew/opt/libpq/bin']),
    );
  });
});

// ROB-121: a configured tool runs only after the user approved it in main's "Run a program?" box, keyed by the path as
// configured; a tool the core finds itself never asks.
describe.skipIf(process.platform === 'win32')('configured tools ask before they run', () => {
  const POSTGRES = { config: { engine: 'postgres' as const, id: 'conn-1', file: null } };

  /** A tool printing `version`, which leaves `<file>.ran` behind when it runs. */
  function fakeTool(file: string, version: string): string {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, `#!/bin/sh\ntouch "$0.ran"\necho "${version}"\n`, { mode: 0o755 });
    return file;
  }

  /** Only `dir`'s files exist, and PATH is `pathEnv`: the machine's own tools stay out of it. */
  const only = (dir: string, pathEnv = ''): Partial<ToolSearch> => ({
    pathEnv,
    platform: 'linux',
    fs: { isFile: (file) => file.startsWith(dir) && realFileSystem.isFile(file), list: () => [] },
  });

  it('a configured tool asks once, then runs without asking', async () => {
    const main = fakeMain();
    const t = setupTransfer({ ...POSTGRES, main: main.main });
    const pgDump = fakeTool(path.join(t.dir, 'pg_dump'), 'pg_dump (PostgreSQL) 16.4');
    const psql = fakeTool(path.join(t.dir, 'psql'), 'psql (PostgreSQL) 16.4');
    t.core.services.store.settings.set('transfer.toolPaths', { pg_dump: pgDump, psql });
    const statuses = await toolStatuses(t.core.services, 'conn-1', { windowId: 'w1' }, only(t.dir));
    expect(statuses.find((s) => s.name === 'pg_dump')).toMatchObject({
      path: pgDump,
      version: 'pg_dump (PostgreSQL) 16.4',
    });
    expect(main.programs).toEqual([
      { windowId: 'w1', use: 'dumpTool', name: 'pg_dump', program: pgDump, args: [] },
      { windowId: 'w1', use: 'restoreTool', name: 'psql', program: psql, args: [] },
    ]);
    await toolStatuses(t.core.services, 'conn-1', { windowId: 'w1' }, only(t.dir));
    const chosen = await chooseTool(t.core.services, 'conn-1', ['pg_dump'], 'dumpTool', { windowId: 'w1' });
    expect(chosen).toMatchObject({ name: 'pg_dump', path: pgDump });
    expect(main.programs).toHaveLength(2);
  });

  it('a declined tool does not run --version', async () => {
    const main = fakeMain({ confirmProgram: false });
    const t = setupTransfer({ ...POSTGRES, main: main.main });
    const pgDump = fakeTool(path.join(t.dir, 'pg_dump'), 'pg_dump (PostgreSQL) 16.4');
    t.core.services.store.settings.set('transfer.toolPaths', { pg_dump: pgDump });
    vi.mocked(execFile).mockClear();
    const statuses = await toolStatuses(t.core.services, 'conn-1', { windowId: 'w1' }, only(t.dir));
    expect(statuses.find((s) => s.name === 'pg_dump')).toEqual({
      name: 'pg_dump',
      path: null,
      version: null,
      compatible: null,
      note: 'Run a program? was declined for pg_dump',
    });
    // A backup asking for it again is refused without the box until a restart or a changed setting (ROB-121, the
    // security review of #115), and nothing runs either way.
    await expect(
      chooseTool(t.core.services, 'conn-1', ['pg_dump'], 'dumpTool', { windowId: 'w1' }),
    ).rejects.toMatchObject({
      code: 'PROMPT_CANCELLED',
      hint: withBrand('Change the setting, or restart {brand} to be asked again'),
    });
    expect(execFile).not.toHaveBeenCalled();
    expect(existsSync(`${pgDump}.ran`)).toBe(false);
    expect(main.programs).toHaveLength(1);
  });

  it('an auto-detected tool never asks', async () => {
    const main = fakeMain({ confirmProgram: false });
    const t = setupTransfer({ ...POSTGRES, main: main.main });
    const pgDump = fakeTool(path.join(t.dir, 'bin', 'pg_dump'), 'pg_dump (PostgreSQL) 16.4');
    const statuses = await toolStatuses(
      t.core.services,
      'conn-1',
      { windowId: 'w1' },
      only(t.dir, path.dirname(pgDump)),
    );
    expect(statuses.find((s) => s.name === 'pg_dump')).toMatchObject({
      path: pgDump,
      version: 'pg_dump (PostgreSQL) 16.4',
    });
    expect(main.programs).toEqual([]);
  });

  // Review Focus 4: a package manager's upgrade repoints its links (Homebrew's bin/pg_dump → Cellar/<version>/…).
  it('a configured path behind a link whose target changes is still approved', async () => {
    const main = fakeMain();
    const t = setupTransfer({ ...POSTGRES, main: main.main });
    const v16 = fakeTool(path.join(t.dir, 'Cellar', '16', 'pg_dump'), 'pg_dump (PostgreSQL) 16.4');
    const v17 = fakeTool(path.join(t.dir, 'Cellar', '17', 'pg_dump'), 'pg_dump (PostgreSQL) 17.2');
    const link = path.join(t.dir, 'bin', 'pg_dump');
    mkdirSync(path.dirname(link));
    symlinkSync(v16, link);
    t.core.services.store.settings.set('transfer.toolPaths', { pg_dump: link });
    const version = async () =>
      (await toolStatuses(t.core.services, 'conn-1', { windowId: 'w1' }, only(t.dir))).find(
        (s) => s.name === 'pg_dump',
      )?.version;
    expect(await version()).toBe('pg_dump (PostgreSQL) 16.4');
    rmSync(link);
    symlinkSync(v17, link);
    expect(await version()).toBe('pg_dump (PostgreSQL) 17.2');
    expect(main.programs.map((p) => p.program)).toEqual([link]);
  });

  it('a changed configured path asks again', async () => {
    const main = fakeMain();
    const t = setupTransfer({ ...POSTGRES, main: main.main });
    const first = fakeTool(path.join(t.dir, 'a', 'pg_dump'), 'pg_dump (PostgreSQL) 16.4');
    const second = fakeTool(path.join(t.dir, 'b', 'pg_dump'), 'pg_dump (PostgreSQL) 17.2');
    for (const pgDump of [first, second, first]) {
      t.core.services.store.settings.set('transfer.toolPaths', { pg_dump: pgDump });
      await toolStatuses(t.core.services, 'conn-1', { windowId: 'w1' }, only(t.dir));
    }
    expect(main.programs.map((p) => p.program)).toEqual([first, second]);
  });

  it('transfer.tools asks on the window that called it', async () => {
    const main = fakeMain();
    const t = setupTransfer({ ...POSTGRES, main: main.main });
    const pgDump = fakeTool(path.join(t.dir, 'pg_dump'), 'pg_dump (PostgreSQL) 16.4');
    t.core.services.store.settings.set('transfer.toolPaths', { pg_dump: pgDump });
    await t.client.transfer.tools({ connectionId: 'conn-1' });
    expect(main.programs).toEqual([
      { windowId: 'w1', use: 'dumpTool', name: 'pg_dump', program: pgDump, args: [] },
    ]);
  });
});

describe('versions', () => {
  it.each([
    ['pg_dump (PostgreSQL) 17.5', 17],
    ['pg_dump (PostgreSQL) 9.6.24', 9],
    ['mysqldump  Ver 9.3.0 for macos14.7 on arm64 (Homebrew)', 9],
    ['mariadb-dump from 11.8.2-MariaDB, client 10.19 for Linux (x86_64)', 11],
    ['nonsense', null],
  ])('parses %j', (text, major) => {
    expect(parseVersion(text)).toEqual({ text, major });
  });

  it('reads the server major from the version number', () => {
    expect(serverMajor('postgres', 170002)).toBe(17);
    expect(serverMajor('postgres', 90624)).toBe(9);
    expect(serverMajor('mysql', 80040)).toBe(8);
    expect(serverMajor('postgres', null)).toBeNull();
  });

  it("needs pg_dump and pg_restore at least the server's major", () => {
    const old = compatibility('pg_dump', 16, 17);
    expect(old.compatible).toBe(false);
    expect(old.note).toContain('17');
    expect(compatibility('pg_dump', 17, 17)).toEqual({ compatible: true });
    expect(compatibility('pg_dump', 18, 14)).toEqual({ compatible: true });
    expect(compatibility('pg_restore', 16, 17).compatible).toBe(false);
    expect(compatibility('pg_dump', null, 17)).toEqual({ compatible: null });
    expect(compatibility('psql', 12, 17)).toEqual({ compatible: true });
    expect(compatibility('mysql', 9, 8, 'mysql')).toEqual({ compatible: true });
  });

  // XFER-4: pg_restore 17 sends SET transaction_timeout, which a Postgres 14 server rejects.
  it("needs pg_restore no newer than the server's major", () => {
    const newer = compatibility('pg_restore', 17, 14, 'postgres');
    expect(newer.compatible).toBe(false);
    expect(newer.note).toBe(
      'pg_restore 17 is newer than the server (14); install pg_restore 14, or set its path.',
    );
    expect(compatibility('pg_restore', 17, 17, 'postgres')).toEqual({ compatible: true });
    expect(compatibility('pg_restore', null, 14, 'postgres')).toEqual({ compatible: null });
  });

  // #82: mysqldump 9 dumps a MySQL 8.4 server with options the server rejects.
  it("needs mysqldump no newer than a MySQL server's major", () => {
    const newer = compatibility('mysqldump', 9, 8, 'mysql');
    expect(newer.compatible).toBe(false);
    expect(newer.note).toBe(
      'mysqldump 9 is newer than the server (8); install mysqldump 8, or set its path.',
    );
    expect(compatibility('mysqldump', 8, 8, 'mysql')).toEqual({ compatible: true });
    expect(compatibility('mysqldump', 8, 9, 'mysql')).toEqual({ compatible: true });
    expect(compatibility('mysqldump', null, 8, 'mysql')).toEqual({ compatible: null });
    // MariaDB numbers its majors on another scale; the rule is MySQL's.
    expect(
      compatibility(
        'mysqldump',
        11,
        10,
        'mariadb',
        'mysqldump from 11.8.2-MariaDB, client 10.19 for Linux (x86_64)',
      ),
    ).toEqual({ compatible: true });
  });

  // ROB-108: MySQL 9 clients no longer have mysql_native_password, which MariaDB accounts sign in with by default.
  describe("MySQL's own clients on MariaDB", () => {
    const MYSQL_9 = {
      mysql: 'mysql  Ver 9.3.0 for macos14.7 on arm64 (Homebrew)',
      mysqldump: 'mysqldump  Ver 9.3.0 for macos14.7 on arm64 (Homebrew)',
    };

    it.each(['mysql', 'mysqldump'] as const)('refuses a MySQL 9 %s for a MariaDB server', (tool) => {
      expect(compatibility(tool, 9, 11, 'mariadb', MYSQL_9[tool])).toEqual({
        compatible: false,
        note:
          `${tool} 9 is MySQL's client, which can't sign in to MariaDB; install MariaDB's client tools ` +
          '(brew install mariadb on macOS), or set its path in Settings → Import and export.',
      });
      expect(
        compatibility(tool, 10, 11, 'mariadb', MYSQL_9[tool].replace('9.3.0', '10.0.1')).compatible,
      ).toBe(false);
    });

    it('keeps a MySQL 9 client for a MySQL server', () => {
      expect(compatibility('mysql', 9, 8, 'mysql', MYSQL_9.mysql)).toEqual({ compatible: true });
      expect(compatibility('mysqldump', 9, 9, 'mysql', MYSQL_9.mysqldump)).toEqual({ compatible: true });
    });

    it("keeps MySQL 8's clients and MariaDB's own builds of mysql and mysqldump", () => {
      const ok = { compatible: true };
      expect(
        compatibility('mysql', 8, 11, 'mariadb', 'mysql  Ver 8.4.11 for macos26.6 on arm64 (Homebrew)'),
      ).toEqual(ok);
      // MariaDB 10's mysql reports its own client version, 15.1, before the server version it ships with.
      expect(
        compatibility(
          'mysql',
          15,
          10,
          'mariadb',
          'mysql  Ver 15.1 Distrib 10.6.12-MariaDB, for debian-linux-gnu',
        ),
      ).toEqual(ok);
      expect(
        compatibility(
          'mysql',
          11,
          11,
          'mariadb',
          'mysql from 11.8.2-MariaDB, client 15.2 for osx10.20 (arm64)',
        ),
      ).toEqual(ok);
      expect(
        compatibility('mariadb-dump', 11, 11, 'mariadb', 'mariadb-dump from 11.8.2-MariaDB, client 10.19'),
      ).toEqual(ok);
      expect(compatibility('mysql', null, 11, 'mariadb', 'nonsense')).toEqual({ compatible: null });
    });
  });
});

const endpoint = {
  host: '127.0.0.1',
  port: 6543,
  socketPath: null,
  user: 'alice',
  password: 'pw-SECRET-42',
  database: 'shop',
  ssl: { mode: 'verify-full' as const, caFile: '/ca.crt', certFile: null, keyFile: null },
};

const backupOptions: BackupOptions = {
  format: 'plain',
  schemaOnly: false,
  dataOnly: false,
  includeTables: [],
  excludeTables: [],
  noOwner: false,
  noPrivileges: false,
  singleTransaction: true,
  routines: true,
  triggers: true,
  events: true,
  extraArgs: [],
};

const restoreOptions: RestoreOptions = {
  clean: false,
  createDatabase: false,
  stopOnError: true,
  extraArgs: [],
};

describe('argument builders never carry the password', () => {
  it('pg_dump: connection, format and every option', () => {
    const args = pgDumpArgs(
      endpoint,
      'shop',
      {
        ...backupOptions,
        format: 'custom',
        schemaOnly: true,
        includeTables: ['public.a', 'b'],
        excludeTables: ['c'],
        noOwner: true,
        noPrivileges: true,
        extraArgs: ['--quote-all-identifiers'],
      },
      '/out/x.dump',
    );
    expect(args).toEqual([
      '--host=127.0.0.1',
      '--port=6543',
      '--username=alice',
      "--dbname=dbname='shop'",
      '--no-password',
      '--file=/out/x.dump',
      '--format=custom',
      '--verbose',
      '--schema-only',
      '--table=public.a',
      '--table=b',
      '--exclude-table=c',
      '--no-owner',
      '--no-privileges',
      '--quote-all-identifiers',
    ]);
    expect(args.join(' ')).not.toContain('SECRET');
  });

  it('mysqldump: the option file first, then the options and the database', () => {
    const args = mysqlDumpArgs(
      '/tmp/opt.cnf',
      endpoint,
      'shop',
      {
        ...backupOptions,
        dataOnly: true,
        excludeTables: ['logs'],
        triggers: false,
        includeTables: ['a', 'b'],
      },
      '/out/x.sql',
    );
    expect(args).toEqual([
      '--defaults-extra-file=/tmp/opt.cnf',
      '--result-file=/out/x.sql',
      '--single-transaction',
      '--routines',
      '--skip-triggers',
      '--events',
      '--no-create-info',
      '--ignore-table=shop.logs',
      '--',
      'shop',
      'a',
      'b',
    ]);
    expect(args.join(' ')).not.toContain('SECRET');
  });

  it('mysqldump against MySQL leaves GTID_PURGED out, so the dump restores into another database', () => {
    const args = mysqlDumpArgs('/tmp/o.cnf', endpoint, 'shop', backupOptions, '/out/x.sql', {
      gtidPurgedOff: true,
    });
    expect(args).toContain('--set-gtid-purged=OFF');
    expect(args.indexOf('--set-gtid-purged=OFF')).toBeLessThan(args.indexOf('shop'));
    expect(mysqlDumpArgs('/tmp/o.cnf', endpoint, 'shop', backupOptions, '/out/x.sql')).not.toContain(
      '--set-gtid-purged=OFF',
    );
  });

  it("MySQL's mysqldump against MariaDB doesn't read COLUMN_STATISTICS, which MariaDB lacks", () => {
    const args = mysqlDumpArgs('/tmp/o.cnf', endpoint, 'shop', backupOptions, '/out/x.sql', {
      columnStatisticsOff: true,
    });
    expect(args).toContain('--column-statistics=0');
    expect(args[0]).toBe('--defaults-extra-file=/tmp/o.cnf');
    expect(args.indexOf('--column-statistics=0')).toBeLessThan(args.indexOf('--'));
    expect(mysqlDumpArgs('/tmp/o.cnf', endpoint, 'shop', backupOptions, '/out/x.sql')).not.toContain(
      '--column-statistics=0',
    );
  });

  // ROB-111: MySQL 8's mysqldump queries information_schema.COLUMN_STATISTICS, which MariaDB doesn't have, and exits
  // with code 2; MariaDB's own builds and its mariadb-dump don't know the option that turns that off.
  describe('flags for the dump tool and the server', () => {
    const MYSQL_84 = 'mysqldump  Ver 8.4.11 for macos26.6 on arm64 (Homebrew)';
    const MYSQL_80 = 'mysqldump  Ver 8.0.36 for Linux on x86_64 (MySQL Community Server - GPL)';
    const MARIADB_MYSQLDUMP = 'mysqldump from 11.8.2-MariaDB, client 10.19 for Linux (x86_64)';

    it.each([MYSQL_84, MYSQL_80])("turns column statistics off for MySQL's %s on MariaDB", (version) => {
      expect(dumpToolFlags('mariadb', { name: 'mysqldump', version })).toEqual({
        gtidPurgedOff: false,
        columnStatisticsOff: true,
      });
    });

    it("leaves MariaDB's own tools, and a mysqldump of unknown version, as they are", () => {
      const none = { gtidPurgedOff: false, columnStatisticsOff: false };
      expect(dumpToolFlags('mariadb', { name: 'mysqldump', version: MARIADB_MYSQLDUMP })).toEqual(none);
      expect(
        dumpToolFlags('mariadb', { name: 'mariadb-dump', version: 'mariadb-dump from 11.8.2-MariaDB' }),
      ).toEqual(none);
      expect(dumpToolFlags('mariadb', { name: 'mysqldump', version: null })).toEqual(none);
    });

    it('against MySQL, leaves GTID_PURGED out and reads column statistics', () => {
      expect(dumpToolFlags('mysql', { name: 'mysqldump', version: MYSQL_84 })).toEqual({
        gtidPurgedOff: true,
        columnStatisticsOff: false,
      });
    });
  });

  it('pg_restore and psql', () => {
    expect(
      // The target database is created by the job, never with --create (which restores into the archive's own
      // database); the archive is a file argument, since pg_restore needs to seek in it.
      pgRestoreArgs(
        endpoint,
        'shop',
        { clean: true, createDatabase: true, stopOnError: true, extraArgs: [] },
        '/in/x.dump',
      ),
    ).toEqual([
      '--host=127.0.0.1',
      '--port=6543',
      '--username=alice',
      "--dbname=dbname='shop'",
      '--no-password',
      '--verbose',
      '--clean',
      '--if-exists',
      '--exit-on-error',
      '--',
      '/in/x.dump',
    ]);
    expect(psqlArgs(endpoint, 'shop', restoreOptions)).toEqual([
      '--host=127.0.0.1',
      '--port=6543',
      '--username=alice',
      "--dbname=dbname='shop'",
      '--no-password',
      '--no-psqlrc',
      '--quiet',
      '--set=ON_ERROR_STOP=1',
    ]);
  });

  it('mysql client: --force without stopOnError', () => {
    expect(mysqlRestoreArgs('/tmp/o.cnf', 'shop', { ...restoreOptions, stopOnError: false })).toEqual([
      '--defaults-extra-file=/tmp/o.cnf',
      '--force',
      '--database=shop',
    ]);
  });

  it('tells a custom-format dump by its PGDMP header', () => {
    const { dir } = setupTransfer();
    writeFileSync(path.join(dir, 'a.dump'), Buffer.from('PGDMP\x01\x0e'));
    writeFileSync(path.join(dir, 'b.sql'), '-- plain\n');
    expect(isCustomDump(path.join(dir, 'a.dump'))).toBe(true);
    expect(isCustomDump(path.join(dir, 'b.sql'))).toBe(false);
  });
});

// A hostile or compromised server can name a database or table like an option: read as one, `--result-file=…` would
// make the tool write a file the user never chose. Every builder passes names (and paths) as data.
const OPTION_LIKE = ['--result-file=/tmp/x', '-e'];

describe('argument builders never let a name be read as an option', () => {
  it.each(OPTION_LIKE)('mysqldump: database and table %s come after the end of options', (name) => {
    const args = mysqlDumpArgs(
      '/tmp/o.cnf',
      endpoint,
      name,
      { ...backupOptions, includeTables: [name], excludeTables: [name], extraArgs: ['--compact'] },
      '/out/x.sql',
    );
    const end = args.indexOf('--');
    expect(args.slice(end + 1)).toEqual([name, name]);
    expect(args.slice(0, end)).not.toContain(name);
    expect(args).toContain(`--ignore-table=${name}.${name}`);
    // The user's own extra arguments are still options.
    expect(args.indexOf('--compact')).toBeLessThan(end);
  });

  it.each(OPTION_LIKE)('mysql client: database %s travels in --database=', (name) => {
    const args = mysqlRestoreArgs('/tmp/o.cnf', name, { ...restoreOptions, extraArgs: ['--compress'] });
    expect(args.at(-1)).toBe(`--database=${name}`);
    expect(args).not.toContain(name);
  });

  it.each(OPTION_LIKE)('pg_dump: database %s in a quoted connection string, tables in --table=', (name) => {
    const args = pgDumpArgs(
      endpoint,
      name,
      { ...backupOptions, includeTables: [name], excludeTables: [name] },
      name,
    );
    expect(args).toContain(`--dbname=dbname='${name}'`);
    expect(args).toContain(`--table=${name}`);
    expect(args).toContain(`--exclude-table=${name}`);
    expect(args).toContain(`--file=${name}`);
    expect(args).not.toContain(name);
  });

  it.each(OPTION_LIKE)('pg_restore: database %s quoted, the archive after the end of options', (name) => {
    const args = pgRestoreArgs(
      endpoint,
      name,
      { ...restoreOptions, extraArgs: ['--single-transaction'] },
      name,
    );
    expect(args.slice(-2)).toEqual(['--', name]);
    expect(args).toContain(`--dbname=dbname='${name}'`);
    expect(args.slice(0, -1)).not.toContain(name);
    expect(args.indexOf('--single-transaction')).toBeLessThan(args.indexOf('--'));
  });

  it.each(OPTION_LIKE)('psql: database %s in a quoted connection string', (name) => {
    const args = psqlArgs(endpoint, name, restoreOptions);
    expect(args).toContain(`--dbname=dbname='${name}'`);
    expect(args).not.toContain(name);
  });

  it('libpq tools: a database name is never read as connection settings', () => {
    // libpq takes a --dbname holding `=` or a URI prefix as a connection string: these would move the connection.
    expect(pgConnectionArgs(endpoint, 'host=evil.example dbname=shop')).toContain(
      `--dbname=dbname='host=evil.example dbname=shop'`,
    );
    expect(pgConnectionArgs(endpoint, 'postgresql://evil.example/shop')).toContain(
      `--dbname=dbname='postgresql://evil.example/shop'`,
    );
    expect(pgConnectionArgs(endpoint, "it's \\ x")).toContain(`--dbname=dbname='it\\'s \\\\ x'`);
  });
});

describe('runTool', () => {
  it('streams output lines, pipes the input file and reports its bytes', async () => {
    const { dir } = setupTransfer();
    const input = path.join(dir, 'in.txt');
    writeFileSync(input, 'hello\n'.repeat(1000));
    const lines: string[] = [];
    let piped = 0;
    await runTool({
      command: process.execPath,
      args: ['-e', 'let n=0;process.stdin.on("data",c=>n+=c.length).on("end",()=>{console.error("got "+n)})'],
      env: {},
      input,
      signal: new AbortController().signal,
      secrets: [],
      onOutput: (line) => lines.push(line),
      onInput: (bytes) => (piped = bytes),
    });
    expect(lines).toContain('got 6000');
    expect(piped).toBe(6000);
  });

  it('fails with TOOL_FAILED, the last output scrubbed of secrets', async () => {
    await expect(
      runTool({
        command: process.execPath,
        args: ['-e', 'console.error("auth failed for pw-SECRET-42"); process.exit(3)'],
        env: {},
        signal: new AbortController().signal,
        secrets: ['pw-SECRET-42'],
        onOutput: () => undefined,
      }),
    ).rejects.toSatisfy((error: { code: string; message: string; detail?: string }) => {
      return (
        error.code === 'TOOL_FAILED' &&
        !JSON.stringify(error).includes('SECRET') &&
        (error.detail ?? '').includes('auth failed for ***')
      );
    });
  });

  // ROB-108: a MySQL 9 client signing in to an account that uses mysql_native_password.
  const failing = (stderr: string, secrets: string[] = []) =>
    runTool({
      command: process.execPath,
      args: ['-e', `console.error(${JSON.stringify(stderr)}); process.exit(2)`],
      env: {},
      signal: new AbortController().signal,
      secrets,
      onOutput: () => undefined,
    });

  it.each([
    "ERROR 2059 (HY000): Authentication plugin 'mysql_native_password' cannot be loaded: dlopen(/opt/homebrew/Cellar/mysql/9.3.0/lib/plugin/mysql_native_password.so, 0x0002): tried: '/opt/homebrew/Cellar/mysql/9.3.0/lib/plugin/mysql_native_password.so' (no such file)",
    "mysqldump: Got error: 2059: Authentication plugin 'mysql_native_password' cannot be loaded: dlopen(/opt/homebrew/Cellar/mysql/9.3.0/lib/plugin/mysql_native_password.so, 0x0002): tried: (no such file) when trying to connect",
  ])('explains a client without the authentication plugin the account uses: %s', async (stderr) => {
    await expect(failing(stderr)).rejects.toMatchObject({
      code: 'TOOL_FAILED',
      message:
        `${process.execPath} can't sign in: it doesn't have the mysql_native_password authentication plugin ` +
        'this account uses, which MySQL 9 clients no longer include.',
      hint:
        "Use MariaDB's client tools (brew install mariadb on macOS) for a MariaDB server, or a client of the " +
        "server's version for MySQL, or set the tool's path in Settings → Import and export.",
    });
  });

  it('explains a server without the authentication plugin the account uses', async () => {
    await expect(
      failing("ERROR 1524 (HY000): Plugin 'mysql_native_password' is not loaded"),
    ).rejects.toMatchObject({
      code: 'TOOL_FAILED',
      message:
        `${process.execPath} can't sign in: the server doesn't have the mysql_native_password authentication ` +
        'plugin this account uses.',
      hint: 'Switch the account to caching_sha2_password, or load mysql_native_password on the server.',
    });
  });

  it('names only the plugin, never the rest of the output, and scrubs the detail', async () => {
    await expect(
      failing("Authentication plugin 'client_ed25519' cannot be loaded for pw-SECRET-42", ['pw-SECRET-42']),
    ).rejects.toSatisfy((error: { message: string; detail?: string }) => {
      return (
        error.message.includes("doesn't have the client_ed25519 authentication plugin this account uses.") &&
        !error.message.includes('MySQL 9') &&
        !JSON.stringify(error).includes('SECRET') &&
        (error.detail ?? '').includes('***')
      );
    });
    // A quote or other text in the plugin's place is not a plugin name.
    await expect(failing("Authentication plugin 'x' y' cannot be loaded")).rejects.toMatchObject({
      message: `${process.execPath} failed (exit code 2)`,
    });
  });

  it('fails with TOOL_NOT_FOUND for a missing program, naming a known tool by its id', async () => {
    const run = (command: string) =>
      runTool({
        command,
        args: [],
        env: {},
        signal: new AbortController().signal,
        secrets: [],
        onOutput: () => undefined,
      }).catch((error: unknown) => error);
    const unknown = await run('/no/such/tool');
    expect(unknown).toMatchObject({ code: 'TOOL_NOT_FOUND' });
    expect(unknown).not.toHaveProperty('data.tool');
    expect(await run('/no/such/pg_dump')).toMatchObject({
      code: 'TOOL_NOT_FOUND',
      data: { tool: 'pg_dump' },
    });
  });

  it('is cancelled by the signal, killing the process', async () => {
    const controller = new AbortController();
    const running = runTool({
      command: process.execPath,
      args: ['-e', 'setInterval(() => {}, 1000)'],
      env: {},
      signal: controller.signal,
      secrets: [],
      onOutput: () => undefined,
    });
    setTimeout(() => controller.abort(), 200);
    const at = Date.now();
    await expect(running).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(Date.now() - at).toBeLessThan(2000);
  });

  it('does not pass an inherited PGPASSWORD or MYSQL_PWD on', async () => {
    process.env['PGPASSWORD'] = 'inherited';
    try {
      const lines: string[] = [];
      await runTool({
        command: process.execPath,
        args: ['-e', 'console.log(String(process.env.PGPASSWORD) + " " + String(process.env.EXTRA))'],
        env: { EXTRA: 'yes' },
        signal: new AbortController().signal,
        secrets: [],
        onOutput: (l) => lines.push(l),
      });
      expect(lines).toEqual(['undefined yes']);
    } finally {
      delete process.env['PGPASSWORD'];
    }
  });
});

describe('backupSqlite', () => {
  it('copies a database that is open and being written, with page progress', async () => {
    const { dir } = setupTransfer();
    const source = path.join(dir, 'src.db');
    const db = new Database(source);
    db.exec('CREATE TABLE t (n INTEGER, s TEXT)');
    const insert = db.prepare('INSERT INTO t VALUES (?, ?)');
    db.transaction(() => {
      for (let i = 0; i < 20_000; i++) insert.run(i, 'x'.repeat(100));
    })();
    const target = path.join(dir, 'copy.db');
    const progress: [number, number][] = [];
    try {
      await backupSqlite(source, target, new AbortController().signal, (done, total) =>
        progress.push([done, total]),
      );
    } finally {
      db.close();
    }
    const copy = new Database(target, { readonly: true });
    try {
      expect(copy.prepare('SELECT count(*) AS n FROM t').get()).toEqual({ n: 20_000 });
      expect(copy.pragma('integrity_check', { simple: true })).toBe('ok');
    } finally {
      copy.close();
    }
    expect(progress.length).toBeGreaterThan(0);
    const [done, total] = progress.at(-1)!;
    expect(done).toBe(total);
    expect(readdirParts(dir)).toEqual([]);
  });

  it('removes the partial copy when cancelled', async () => {
    const { dir } = setupTransfer();
    const source = path.join(dir, 'src.db');
    const db = new Database(source);
    db.exec('CREATE TABLE t (s TEXT)');
    const insert = db.prepare('INSERT INTO t VALUES (?)');
    db.transaction(() => {
      for (let i = 0; i < 50_000; i++) insert.run('y'.repeat(200));
    })();
    db.close();
    const controller = new AbortController();
    const target = path.join(dir, 'copy.db');
    await expect(
      backupSqlite(source, target, controller.signal, () => controller.abort()),
    ).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(existsSync(target)).toBe(false);
    expect(readdirParts(dir)).toEqual([]);
  });
});

function readdirParts(dir: string): string[] {
  return readdirSync(dir).filter((f) => f.endsWith('.part'));
}
