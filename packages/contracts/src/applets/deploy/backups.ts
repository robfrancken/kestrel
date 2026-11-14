import { z } from 'zod';

import { SERVER_URL_MAX_LENGTH, withServerUrlSecret } from '#contracts/server-changes/secrets';
import { DeployTimeSchema } from './runs';

// Deploy Phase 4 plan §3.4 and §3.5 (2.36.0; DEPLOY-41, DEPLOY-42): backup and heartbeat timers, run by the Server's
// own systemd and changed only through the change-set engine (previewed, approved, with Undo).
//
// - A backup dumps one database with socket or peer authentication (root's unix_socket for MySQL and MariaDB,
//   `postgres` through runuser for Postgres) into /var/backups/<exe>/<slug>/, keeping the newest `keep` dumps. No
//   field takes a credential, so no unit or script can hold one.
// - A heartbeat pings a URL the user chose (a Healthchecks.io check, or any https URL) every few minutes, or after a
//   backup, from the Server. The URL is a secret: deploy.heartbeats.setUrl takes it once, the core keeps it encrypted
//   and writes it on the Server over stdin into a root-only file that no change set, diff, log or record shows, and
//   nothing answers it back. {brand} itself never calls it.

export const BACKUP_ENGINES = ['mysql', 'mariadb', 'postgresql'] as const;
export type BackupEngine = (typeof BACKUP_ENGINES)[number];

/**
 * Names the timer, its script and its folder: `<exe>-backup-<slug>`. A heartbeat's slug works the same way, and its
 * failure unit is `<exe>-heartbeat-<slug>-fail`, so no slug ends in `-fail`: `x`'s would be `x-fail`'s main unit.
 */
export const BACKUP_SLUG_PATTERN = /^(?!.*-fail$)[a-z0-9][a-z0-9-]{0,31}$/;
export const BACKUP_DATABASE_PATTERN = /^[A-Za-z0-9_]{1,64}$/;
/** `hourly`, `daily`, or `daily at HH:MM` in the Server's time zone. */
export const BACKUP_SCHEDULE_PATTERN = /^(?:hourly|daily|daily at (?:[01]\d|2[0-3]):[0-5]\d)$/;
export const BACKUP_DUMP_NAME_PATTERN = /^[A-Za-z0-9_]{1,64}-\d{8}-\d{6}\.sql\.gz$/;
export const BACKUP_KEEP_MAX = 90;
export const BACKUPS_MAX = 20;
export const HEARTBEATS_MAX = 20;
export const HEARTBEAT_EVERY_MINUTES = [5, 10, 15, 30, 60] as const;
export const HEARTBEAT_URL_MAX_LENGTH = SERVER_URL_MAX_LENGTH;

/** The `backup` area's requests: `start` is Run now; `remove` keeps the dumps unless `purge`. */
export type BackupChangeRequest =
  | {
      area: 'backup';
      action: 'install';
      slug: string;
      engine: BackupEngine;
      database: string;
      schedule: string;
      keep: number;
    }
  | { area: 'backup'; action: 'remove'; slug: string; purge: boolean }
  | { area: 'backup'; action: 'start'; slug: string };

/** The `heartbeat` area's requests: `install` needs `every`, `after` (a backup's slug) or both; `start` pings once. */
export type HeartbeatChangeRequest =
  | {
      area: 'heartbeat';
      action: 'install';
      slug: string;
      every?: (typeof HEARTBEAT_EVERY_MINUTES)[number];
      after?: string;
    }
  | { area: 'heartbeat'; action: 'remove' | 'start'; slug: string };

export interface ServerBackupDump {
  name: string;
  bytes: number;
  at: string;
}

/** A backup timer as the Server has it, and its dumps by name and size, newest first. */
export interface ServerBackup {
  slug: string;
  engine: BackupEngine;
  database: string;
  schedule: string;
  keep: number;
  nextRunAt: string | null;
  lastRun: { at: string; ok: boolean } | null;
  heartbeat: string | null; // the heartbeat that pings after it
  dumps: ServerBackupDump[];
}

/**
 * A heartbeat's last ping (2.63.0, DEPLOY-42), from its units' state on the Server: when the newest of its ping and its
 * failure ping finished, whether it got through (curl's success), and whether it was the failure ping a failed backup
 * sends to `<url>/fail`. Never where it pinged.
 */
export interface ServerHeartbeatPing {
  at: string;
  ok: boolean;
  fail: boolean;
}

/**
 * A heartbeat: where it pings (the host only), whether the core holds its URL, whether its timer is installed, and its
 * last ping (2.63.0; absent before the first, or when it isn't installed).
 */
export interface ServerHeartbeat {
  slug: string;
  host: string | null;
  urlSet: boolean;
  every: (typeof HEARTBEAT_EVERY_MINUTES)[number] | null;
  after: string | null;
  installed: boolean;
  lastPing?: ServerHeartbeatPing;
}

// ── Schemas ──────────────────────────────────────────────────────────────────────────────────────────────────────

export const BackupEngineSchema = z.enum(BACKUP_ENGINES);
export const BackupSlugSchema = z
  .string()
  .regex(BACKUP_SLUG_PATTERN, 'Lowercase letters, digits and -, not ending in -fail');
export const BackupDatabaseSchema = z.string().regex(BACKUP_DATABASE_PATTERN, 'Letters, digits and _');
export const BackupScheduleSchema = z
  .string()
  .regex(BACKUP_SCHEDULE_PATTERN, "hourly, daily, or 'daily at HH:MM'");
export const HeartbeatEverySchema = z.union(HEARTBEAT_EVERY_MINUTES.map((minutes) => z.literal(minutes)));

export const BackupChangeRequestSchema = z.discriminatedUnion('action', [
  z.strictObject({
    area: z.literal('backup'),
    action: z.literal('install'),
    slug: BackupSlugSchema,
    engine: BackupEngineSchema,
    database: BackupDatabaseSchema,
    schedule: BackupScheduleSchema,
    keep: z.number().int().min(1).max(BACKUP_KEEP_MAX),
  }),
  z.strictObject({
    area: z.literal('backup'),
    action: z.literal('remove'),
    slug: BackupSlugSchema,
    purge: z.boolean().default(false), // the dumps go too: the destructive rung
  }),
  z.strictObject({ area: z.literal('backup'), action: z.literal('start'), slug: BackupSlugSchema }),
]);

export const HeartbeatChangeRequestSchema = z.discriminatedUnion('action', [
  z
    .strictObject({
      area: z.literal('heartbeat'),
      action: z.literal('install'),
      slug: BackupSlugSchema,
      every: HeartbeatEverySchema.optional(),
      after: BackupSlugSchema.optional(),
    })
    .refine((request) => request.every !== undefined || request.after !== undefined, {
      message: 'Ping every few minutes, after a backup, or both',
      path: ['every'],
    }),
  z.strictObject({
    area: z.literal('heartbeat'),
    action: z.enum(['remove', 'start']),
    slug: BackupSlugSchema,
  }),
]);

/**
 * `shape` with deploy.heartbeats.setUrl's URL, as `secret` so the core's redactor scrubs it wherever it is logged by
 * mistake: the server-changes rules for a URL the Server calls (server-changes/secrets.ts, shared with the monitor
 * applet's webhook since 2.61.0).
 */
export const withHeartbeatUrl = withServerUrlSecret;

export const HeartbeatUrlSchema = withHeartbeatUrl({});

export const ServerBackupDumpSchema = z.object({
  name: z.string().regex(BACKUP_DUMP_NAME_PATTERN),
  bytes: z.number().int().nonnegative(),
  at: DeployTimeSchema,
});

export const ServerBackupSchema = z.object({
  slug: BackupSlugSchema,
  engine: BackupEngineSchema,
  database: BackupDatabaseSchema,
  schedule: BackupScheduleSchema,
  keep: z.number().int().min(1).max(BACKUP_KEEP_MAX),
  nextRunAt: DeployTimeSchema.nullable(),
  lastRun: z.object({ at: DeployTimeSchema, ok: z.boolean() }).nullable(),
  heartbeat: BackupSlugSchema.nullable(),
  dumps: z.array(ServerBackupDumpSchema).max(BACKUP_KEEP_MAX),
});

export const ServerHeartbeatPingSchema = z.object({
  at: DeployTimeSchema,
  ok: z.boolean(),
  fail: z.boolean(),
});

export const ServerHeartbeatSchema = z.object({
  slug: BackupSlugSchema,
  host: z.string().max(253).nullable(),
  urlSet: z.boolean(),
  every: HeartbeatEverySchema.nullable(),
  after: BackupSlugSchema.nullable(),
  installed: z.boolean(),
  lastPing: ServerHeartbeatPingSchema.optional(),
});
