import { describe, expect, it } from 'vitest';

import { schemaKeys } from '#contracts/__tests__/schema-keys';
import {
  BACKUP_BEFORE_RESTORE_MAX,
  BACKUP_ENGINES,
  BACKUP_SQL_ENGINES,
  DEPLOY_METHODS,
  DEPLOY_SERVER_REASONS,
  ManagedPathSchema,
  SERVER_CHANGE_ACTIONS,
  SERVER_CHANGE_WARNINGS,
  ServerBackupSchema,
  ServerChangeRequestSchema,
} from '#contracts/index';

// 2.67.0 (WP 15.28): restoring a server backup, SQLite backups, and copying a dump to this computer. A restore is the
// `backup` area's change set: it names the dump, the Project environment whose Laravel app shows its maintenance page
// while it runs, and whether the user chose a dump older than the backup's newest. A SQLite backup copies a file under
// an app folder. A download writes only a .gz file the user picked.

const install = {
  area: 'backup',
  action: 'install',
  slug: 'app',
  engine: 'sqlite',
  database: 'database',
  path: '/var/www/shop/shared/database/database.sqlite',
  schedule: 'daily',
  keep: 7,
};
const restore = {
  area: 'backup',
  action: 'restore',
  slug: 'shop',
  dump: 'shop-20261114-031500.sql.gz',
  projectId: 'p1',
  environmentKey: 'production',
};
const ok = (request: unknown) => ServerChangeRequestSchema.safeParse(request).success;
const without = (request: object, key: string): Record<string, unknown> =>
  Object.fromEntries(Object.entries(request).filter(([name]) => name !== key));

describe('SQLite backups', () => {
  it('copies a SQLite file under an app folder, named by its path', () => {
    expect(BACKUP_ENGINES).toContain('sqlite');
    expect(BACKUP_SQL_ENGINES).not.toContain('sqlite');
    expect(ok(install)).toBe(true);
    for (const path of [
      '/srv/app/db.sqlite3',
      '/opt/app/data/app.db',
      '/home/deploy/shop/shared/database/database.sqlite',
    ])
      expect(ok({ ...install, path }), path).toBe(true);
    for (const path of [
      '/etc/shadow.db',
      '/root/app.sqlite',
      '/var/www/shop/../../etc/x.sqlite',
      '/var/www/shop/./x.sqlite',
      '/var/www/shop/database.sql',
      '/var/www/shop/data base.sqlite',
      'var/www/shop/x.sqlite',
      `/var/www/${'a'.repeat(1020)}.db`,
    ])
      expect(ok({ ...install, path }), path).toBe(false);
  });

  it('takes a path only for SQLite, and always for it', () => {
    const withoutPath = without(install, 'path');
    expect(ok(withoutPath)).toBe(false);
    for (const engine of BACKUP_SQL_ENGINES) expect(ok({ ...install, engine }), engine).toBe(false);
    expect(ok({ ...withoutPath, engine: 'mysql' })).toBe(true);
  });

  it('lists a SQLite backup with its file and its .sqlite3.gz dumps', () => {
    const backup = {
      slug: 'app',
      engine: 'sqlite',
      database: 'database',
      path: install.path,
      schedule: 'daily',
      keep: 7,
      nextRunAt: null,
      lastRun: null,
      heartbeat: null,
      dumps: [{ name: 'database-20261114-031500.sqlite3.gz', bytes: 2048, at: '2026-11-14T03:15:00.000Z' }],
      beforeRestore: [],
    };
    expect(ServerBackupSchema.safeParse(backup).success).toBe(true);
    expect(ServerBackupSchema.safeParse({ ...backup, path: '/etc/passwd' }).success).toBe(false);
    for (const name of ['database-20261114-031500.sqlite', 'database-20261114-031500.db.gz'])
      expect(ServerBackupSchema.safeParse({ ...backup, dumps: [{ ...backup.dumps[0], name }] }).success).toBe(
        false,
      );
  });
});

describe('a restore', () => {
  it('names the dump, the app it takes down, and says nothing of an older dump unless told', () => {
    expect(SERVER_CHANGE_ACTIONS).toContain('restore');
    expect(ServerChangeRequestSchema.parse(restore)).toEqual({
      ...restore,
      beforeRestore: false,
      olderAnyway: false,
    });
    expect(ok({ ...restore, beforeRestore: true, olderAnyway: true })).toBe(true);
    expect(ok({ ...restore, dump: 'shop-20261114-031500.sqlite3.gz' })).toBe(true);
  });

  it('refuses a dump name that could leave the backup’s folder, and anything it doesn’t name', () => {
    for (const dump of ['../shop-20261114-031500.sql.gz', 'before-restore/shop.sql.gz', 'shop.sql', ''])
      expect(ok({ ...restore, dump }), dump).toBe(false);
    for (const key of ['projectId', 'environmentKey', 'dump'] as const)
      expect(ok(without(restore, key)), key).toBe(false);
    // No credential, and no command of the user's: the core renders the script from these values alone.
    expect(ok({ ...restore, password: 'x' })).toBe(false);
    expect(ok({ ...restore, database: 'other' })).toBe(false);
  });

  it('warns what it loses and that the app is down, and names its refusals', () => {
    expect(SERVER_CHANGE_WARNINGS).toEqual(
      expect.arrayContaining(['restoreLosesChanges', 'restoreOlderDump', 'restoreAppDown']),
    );
    expect(DEPLOY_SERVER_REASONS).toEqual(
      expect.arrayContaining([
        'restoreNewerDumps',
        'restoreNeedsLaravel',
        'backupDumpMissing',
        'backupFileMissing',
        'restoreDiskLow',
      ]),
    );
  });

  it('lists the dumps restores took first apart from the backup’s own, up to a cap', () => {
    const dump = { name: 'shop-20261114-120000.sql.gz', bytes: 10, at: '2026-11-14T12:00:00.000Z' };
    const backup = {
      slug: 'shop',
      engine: 'mysql',
      database: 'shop',
      path: null,
      schedule: 'daily',
      keep: 7,
      nextRunAt: null,
      lastRun: null,
      heartbeat: null,
      dumps: [],
      beforeRestore: [dump],
    };
    expect(ServerBackupSchema.safeParse(backup).success).toBe(true);
    expect(
      ServerBackupSchema.safeParse({
        ...backup,
        beforeRestore: Array.from({ length: BACKUP_BEFORE_RESTORE_MAX + 1 }, () => dump),
      }).success,
    ).toBe(false);
  });

  it('writes its script at a path of the backup’s own', () => {
    expect(ManagedPathSchema.safeParse('/usr/local/lib/suite/restore-shop.sh').success).toBe(true);
    for (const path of ['/usr/local/lib/suite/restore-Shop.sh', '/usr/local/lib/suite/restore-shop.sh/x'])
      expect(ManagedPathSchema.safeParse(path).success, path).toBe(false);
  });
});

describe('copying a dump to this computer', () => {
  const download = DEPLOY_METHODS['deploy.backups.download'];
  const params = {
    serverId: 's1',
    slug: 'shop',
    dump: 'shop-20261114-031500.sql.gz',
    path: '/Users/me/Downloads/shop-20261114-031500.sql.gz',
  };

  it('writes the dump only to a .gz file the user picked, and answers its size alone', () => {
    expect(download.impl).toBe('15.28');
    expect(download.params.parse(params)).toEqual({ ...params, beforeRestore: false });
    expect(download.params.safeParse({ ...params, path: 'C:\\Users\\me\\shop.sql.GZ' }).success).toBe(true);
    for (const path of ['shop.sql.gz', '/Users/me/shop.sql', '/Users/me/'])
      expect(download.params.safeParse({ ...params, path }).success, path).toBe(false);
    expect(download.params.safeParse({ ...params, dump: '../../etc/shadow' }).success).toBe(false);
    expect(schemaKeys(download.result)).toEqual(['bytes']);
  });
});
