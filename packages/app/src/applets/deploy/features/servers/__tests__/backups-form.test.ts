import type { ServerBackup, ServerService, SuiteError } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import {
  backupRequest,
  blankBackup,
  bytesOf,
  defaultEngine,
  draftOfBackup,
  newerThan,
  restoreRequest,
  type BackupDraft,
} from '../composables/backups';
import { refusalText } from '../composables/context';
import { requestLabel } from '../composables/view';

// WP 15.25 (deploy Phase 4 plan §3.4, PR 8; DEPLOY-41): the Backups tab's form rules. The form reads its values with the
// contract's own schemas, so each bad value is refused on its field before anything reaches the core, and an install
// request never has a field for a credential.

const draft = (values: Partial<BackupDraft> = {}): BackupDraft => ({
  ...blankBackup('mysql'),
  slug: 'shop',
  database: 'shop',
  ...values,
});

const BACKUP: ServerBackup = {
  slug: 'shop',
  engine: 'postgresql',
  database: 'shop_main',
  schedule: 'daily at 03:15',
  keep: 7,
  nextRunAt: null,
  lastRun: null,
  heartbeat: null,
  dumps: [],
  path: null,
  beforeRestore: [],
};

describe('the backup form', () => {
  it('starts blank, nightly at 03:00, keeping seven, on the engine the Server runs', () => {
    expect(blankBackup('mariadb')).toEqual({
      slug: '',
      engine: 'mariadb',
      database: '',
      schedule: 'dailyAt',
      time: '03:00',
      keep: '7',
      path: '',
    });
    const service = (id: ServerService['id'], installed: boolean): ServerService => ({
      id,
      installed,
      active: installed,
      version: null,
    });
    expect(defaultEngine([service('mysql', false), service('postgresql', true)])).toBe('postgresql');
    expect(defaultEngine([service('redis', true)])).toBe('mysql');
    expect(defaultEngine(undefined)).toBe('mysql');
  });

  it('edits a backup from what the Server has', () => {
    expect(draftOfBackup(BACKUP)).toEqual({
      slug: 'shop',
      engine: 'postgresql',
      database: 'shop_main',
      schedule: 'dailyAt',
      time: '03:15',
      keep: '7',
      path: '',
    });
    expect(draftOfBackup({ ...BACKUP, schedule: 'hourly' })).toMatchObject({
      schedule: 'hourly',
      time: '03:00',
    });
    expect(draftOfBackup({ ...BACKUP, schedule: 'daily' })).toMatchObject({ schedule: 'daily' });
  });

  it('makes the install request, values trimmed, with no field for a credential', () => {
    expect(backupRequest(draft({ slug: ' shop ', keep: ' 14 ', time: '23:59' }), [])).toEqual({
      request: {
        area: 'backup',
        action: 'install',
        slug: 'shop',
        engine: 'mysql',
        database: 'shop',
        schedule: 'daily at 23:59',
        keep: 14,
      },
    });
    expect(backupRequest(draft({ schedule: 'hourly', time: 'not a time' }), [])).toMatchObject({
      request: { schedule: 'hourly' },
    });
    expect(backupRequest(draft({ schedule: 'daily' }), [])).toMatchObject({ request: { schedule: 'daily' } });
  });

  it.each([
    ['slug', { slug: '' }],
    ['slug', { slug: 'Shop' }],
    ['slug', { slug: '-shop' }],
    ['slug', { slug: 'shop-fail' }],
    ['slug', { slug: 'shop\nx' }],
    ['slug', { slug: 'a'.repeat(33) }],
    ['database', { database: '' }],
    ['database', { database: 'shop-db' }],
    ['database', { database: "shop'; drop" }],
    ['database', { database: 'a'.repeat(65) }],
    ['time', { time: '24:00' }],
    ['time', { time: '3:15' }],
    ['time', { time: '03:15\nx' }],
    ['keep', { keep: '0' }],
    ['keep', { keep: '91' }],
    ['keep', { keep: '1.5' }],
    ['keep', { keep: 'seven' }],
    ['keep', { keep: '' }],
  ] as const)('refuses a bad %s on its field: %j', (field, values) => {
    expect(backupRequest(draft(values), [])).toEqual({ problems: { [field]: 'invalid' } });
  });

  it('names every bad field at once', () => {
    expect(backupRequest(draft({ slug: 'X', database: '', keep: '0' }), [])).toEqual({
      problems: { slug: 'invalid', database: 'invalid', keep: 'invalid' },
    });
  });

  it('refuses a new backup named like one the Server has; editing that one keeps its name', () => {
    expect(backupRequest(draft(), ['shop'])).toEqual({ problems: { slug: 'taken' } });
    expect(backupRequest(draft(), ['shop'], 'shop')).toMatchObject({ request: { slug: 'shop' } });
  });
});

describe('a dump’s size', () => {
  it('is in kilobytes below a megabyte, then megabytes, then gigabytes', () => {
    expect(bytesOf(512)).toEqual({ unit: 'kilobyte', value: 0.5 });
    expect(bytesOf(48_213_504)).toEqual({ unit: 'megabyte', value: 46 });
    expect(bytesOf(3 * 1024 ** 3)).toEqual({ unit: 'gigabyte', value: 3 });
  });
});

describe('a backup’s change set in words', () => {
  const t = (key: string) => key;

  it('names the backup, and a purge says the dumps go too', () => {
    expect(requestLabel(t, { area: 'backup', action: 'start', slug: 'shop' })).toBe(
      'deploy.changes.area.backup · deploy.changes.action.start · shop',
    );
    expect(requestLabel(t, { area: 'backup', action: 'remove', slug: 'shop', purge: true })).toBe(
      'deploy.changes.area.backup · deploy.changes.action.remove · shop · deploy.server.backups.withDumps',
    );
    expect(requestLabel(t, { area: 'backup', action: 'remove', slug: 'shop', purge: false })).toBe(
      'deploy.changes.area.backup · deploy.changes.action.remove · shop',
    );
  });
});

describe('a backup’s refusal in words (review of #410)', () => {
  const i18n = { t: (key: string) => key };
  const refused = (reason: string, message: string, hint?: string): SuiteError => ({
    code: 'INVALID_INPUT',
    message,
    retryable: false,
    ...(hint === undefined ? {} : { hint }),
    data: { reason },
  });

  it('says which folder or unit {brand} won’t touch and why, as the core names it, never “no header”', () => {
    for (const message of [
      '/var/backups/x/shop on web-1 is a link: it puts no script root runs, or a dump, there',
      '/usr/local/lib/x on web-1 is not root’s: it puts no script root runs, or a dump, there',
      '/var/backups/x on web-1 is writable by other users: it puts no script root runs, or a dump, there',
      '/etc/systemd/system/x-backup-shop.service on web-1 isn’t its own: it doesn’t run it',
    ]) {
      const error = refused('notManaged', message, 'Make it a folder of root’s that only root writes.');
      expect(refusalText(error, i18n, 'backup')).toBe(
        `${message} Make it a folder of root’s that only root writes.`,
      );
    }
    // Elsewhere a managed file without its header still reads from the locale.
    expect(refusalText(refused('notManaged', 'not managed'), i18n, 'site')).toBe(
      'deploy.server.reason.notManaged',
    );
    expect(refusalText(refused('notManaged', 'not managed'), i18n)).toBe('deploy.server.reason.notManaged');
  });

  it('an engine installed but stopped says to start it, as the core’s hint does', () => {
    const error = refused(
      'toolMissing',
      'MySQL isn’t running on web-1',
      'Start it from the Services tab, then try again.',
    );
    expect(refusalText(error, i18n, 'backup')).toBe(
      'MySQL isn’t running on web-1 Start it from the Services tab, then try again.',
    );
    expect(refusalText(error, i18n, 'php')).toBe('deploy.server.reason.toolMissing');
  });

  it('socket authentication keeps its words, then the core’s hint: a password in /root/.my.cnf doesn’t count', () => {
    const hint =
      'Let root log in through the socket (auth_socket), then try again. A password in /root/.my.cnf doesn’t count: the timer can’t read root’s home.';
    expect(
      refusalText(
        refused('backupNeedsSocketAuth', 'MySQL’s admin login needs a password', hint),
        i18n,
        'backup',
      ),
    ).toBe(`deploy.server.reason.backupNeedsSocketAuth ${hint}`);
    expect(refusalText(refused('backupNeedsSocketAuth', 'needs a password'), i18n, 'backup')).toBe(
      'deploy.server.reason.backupNeedsSocketAuth',
    );
  });
});

describe('SQLite backups and restores (WP 15.28)', () => {
  const FILE = '/var/www/shop/shared/database/database.sqlite';
  const dump = (day: number, prefix = 'shop') => ({
    name: `${prefix}-202611${day}-031500.sql.gz`,
    bytes: 1024,
    at: `2026-11-${day}T03:15:00.000Z`,
  });

  it('sends a SQLite backup’s file, and refuses one outside an app folder on its field', () => {
    const sqlite = draft({ engine: 'sqlite', database: 'database', path: ` ${FILE} ` });
    const sent = backupRequest(sqlite, []);
    expect('request' in sent ? sent.request : sent).toMatchObject({
      engine: 'sqlite',
      database: 'database',
      path: FILE,
    });
    for (const path of ['', '/etc/shadow.db', '/var/www/shop/../x.sqlite'])
      expect(backupRequest({ ...sqlite, path }, []), path).toEqual({ problems: { path: 'invalid' } });
    // The other engines send none, whatever the field held when SQLite was chosen.
    const mysql = backupRequest({ ...sqlite, engine: 'mysql' }, []);
    expect('request' in mysql ? Object.keys(mysql.request) : mysql).not.toContain('path');
    expect('request' in mysql).toBe(true);
    expect(draftOfBackup({ ...BACKUP, engine: 'sqlite', path: FILE })).toMatchObject({ path: FILE });
  });

  it('finds the newest dump newer than the one chosen, including those restores took first', () => {
    const backup = { ...BACKUP, dumps: [dump(14), dump(12)], beforeRestore: [dump(13)] };
    expect(newerThan(backup, dump(14))).toBeNull();
    expect(newerThan(backup, dump(12))).toEqual(dump(14));
    expect(newerThan({ ...backup, beforeRestore: [dump(15)] }, dump(14))).toEqual(dump(15));
  });

  it('restores a dump into the chosen environment’s app, saying whether an older one is meant', () => {
    expect(
      restoreRequest(BACKUP, dump(12), true, { projectId: 'p1', environmentKey: 'production' }, true),
    ).toEqual({
      area: 'backup',
      action: 'restore',
      slug: 'shop',
      dump: dump(12).name,
      beforeRestore: true,
      projectId: 'p1',
      environmentKey: 'production',
      olderAnyway: true,
    });
  });
});
