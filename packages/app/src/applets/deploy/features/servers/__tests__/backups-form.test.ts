import type { ServerBackup, ServerService } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import {
  backupRequest,
  blankBackup,
  bytesOf,
  defaultEngine,
  draftOfBackup,
  type BackupDraft,
} from '../composables/backups';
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
