import { brand } from '@suite/brand';
import {
  BACKUP_SQL_ENGINES,
  BackupChangeRequestSchema,
  type BackupChangeRequest,
  type BackupEngine,
  type ServerBackup,
  type ServerBackupDump,
  type ServerChangeRequest,
  type ServerService,
} from '@suite/contracts';

import { sizeOf } from './view';

// The Backups tab's rules (deploy Phase 4 plan §3.4, PR 8): the form as typed, the install request it makes, read with
// the contract's own schema so each bad value is refused on its field before anything reaches the core, and a dump's
// size. No field takes a credential: a backup dumps by socket or peer authentication only, or (WP 15.28) copies a
// SQLite file as its owner. A restore names one of the backup's dumps and the Project environment whose app it takes
// down; a dump older than another of the backup's needs the user to say so.

export type ScheduleKind = 'hourly' | 'daily' | 'dailyAt';
export const SCHEDULE_KINDS: readonly ScheduleKind[] = ['dailyAt', 'daily', 'hourly'];

/** The form as the user typed it: numbers and times as text. */
export interface BackupDraft {
  slug: string;
  engine: BackupEngine;
  database: string;
  schedule: ScheduleKind;
  /** `HH:MM`, for `dailyAt` only. */
  time: string;
  keep: string;
  /** A SQLite backup's file; the other engines send none. */
  path: string;
}

export type BackupField = Exclude<keyof BackupDraft, 'schedule'>;
export type BackupInstall = Extract<BackupChangeRequest, { action: 'install' }>;
/** What is wrong with each field: a value the schema refuses, or a name another backup has. */
export type BackupProblems = Partial<Record<BackupField, 'invalid' | 'taken'>>;

const DEFAULT_TIME = '03:00';

export const blankBackup = (engine: BackupEngine): BackupDraft => ({
  slug: '',
  engine,
  database: '',
  schedule: 'dailyAt',
  time: DEFAULT_TIME,
  keep: '7',
  path: '',
});

/** Where a backup's dumps go on the Server, as the core names its folder. */
export const backupFolder = (slug: string): string => `/var/backups/${brand.executableName}/${slug}`;

/** The first engine the probe found installed, or MySQL. */
export const defaultEngine = (services: readonly ServerService[] | undefined): BackupEngine =>
  BACKUP_SQL_ENGINES.find((engine) => services?.some((s) => s.id === engine && s.installed)) ?? 'mysql';

/** The `HH:MM` of a `daily at HH:MM` schedule; null for `hourly` and `daily`. */
export const scheduleTime = (schedule: string): string | null =>
  /^daily at (\d\d:\d\d)$/.exec(schedule)?.[1] ?? null;

/** The form for a backup the Server has. */
export function draftOfBackup(backup: ServerBackup): BackupDraft {
  const at = scheduleTime(backup.schedule);
  return {
    slug: backup.slug,
    engine: backup.engine,
    database: backup.database,
    schedule: at ? 'dailyAt' : backup.schedule === 'hourly' ? 'hourly' : 'daily',
    time: at ?? DEFAULT_TIME,
    keep: String(backup.keep),
    path: backup.path ?? '',
  };
}

const scheduleOf = (draft: BackupDraft): string =>
  draft.schedule === 'dailyAt' ? `daily at ${draft.time.trim()}` : draft.schedule;

/**
 * The install request the form says, or each field it gets wrong. `taken` lists the Server's backups: a new one named
 * like one of them would replace it, so only `editing` that one may keep its name.
 */
export function backupRequest(
  draft: BackupDraft,
  taken: readonly string[],
  editing: string | null = null,
): { request: BackupInstall } | { problems: BackupProblems } {
  const keep = draft.keep.trim();
  const parsed = BackupChangeRequestSchema.safeParse({
    area: 'backup',
    action: 'install',
    slug: draft.slug.trim(),
    engine: draft.engine,
    database: draft.database.trim(),
    schedule: scheduleOf(draft),
    keep: /^\d{1,3}$/.test(keep) ? Number(keep) : Number.NaN,
    ...(draft.engine === 'sqlite' ? { path: draft.path.trim() } : {}),
  });
  const problems: BackupProblems = {};
  if (!parsed.success)
    for (const issue of parsed.error.issues) {
      const path = issue.path[0];
      const field = path === 'schedule' ? 'time' : path;
      if (
        field === 'slug' ||
        field === 'engine' ||
        field === 'database' ||
        field === 'time' ||
        field === 'keep' ||
        field === 'path'
      )
        problems[field] = 'invalid';
    }
  const slug = draft.slug.trim();
  if (problems.slug === undefined && slug !== editing && taken.includes(slug)) problems.slug = 'taken';
  if (parsed.success && Object.keys(problems).length === 0) return { request: parsed.data as BackupInstall };
  return { problems };
}

/** The newest of the backup's dumps (its own and those restores took first) newer than `dump`; null for none. */
export function newerThan(backup: ServerBackup, dump: ServerBackupDump): ServerBackupDump | null {
  const newer = [...backup.dumps, ...backup.beforeRestore].filter((found) => found.at > dump.at);
  return newer.reduce<ServerBackupDump | null>(
    (newest, found) => (newest && newest.at > found.at ? newest : found),
    null,
  );
}

/** The restore of `dump` into the backup's database, taking down the app of `environment` while it runs. */
export const restoreRequest = (
  backup: ServerBackup,
  dump: ServerBackupDump,
  beforeRestore: boolean,
  environment: { projectId: string; environmentKey: string },
  olderAnyway: boolean,
): ServerChangeRequest => ({
  area: 'backup',
  action: 'restore',
  slug: backup.slug,
  dump: dump.name,
  beforeRestore,
  projectId: environment.projectId,
  environmentKey: environment.environmentKey,
  olderAnyway,
});

/** A dump's bytes in kilobytes below a megabyte, else as sizeOf says, to one decimal place, for Intl's unit format. */
export function bytesOf(bytes: number): { unit: 'kilobyte' | 'megabyte' | 'gigabyte'; value: number } {
  const kb = bytes / 1024;
  return kb < 1024 ? { unit: 'kilobyte', value: Math.round(kb * 10) / 10 } : sizeOf(kb);
}
