import { withBrand } from '@suite/brand';
import {
  BACKUP_DATABASE_PATTERN,
  BACKUP_ENGINES,
  BACKUP_SQL_ENGINES,
  BACKUP_KEEP_MAX,
  BACKUP_SCHEDULE_PATTERN,
  BACKUP_SLUG_PATTERN,
  BackupSqlitePathSchema,
  type Server,
  type ServerChangeRequest,
} from '@suite/contracts';

import { refusal } from '#core/applets/deploy/refusals';
import { newMarker, runRemote, withSignal } from '#core/servers/remote';
import type { AreaInput, AreaModule, AreaPlan, PlannedFile, PlannedOperation } from '../area';
import { parseManaged } from '../header';
import type { LiveFile } from '../read';
import { checked, command, fillTemplate, rootFile, template, unsafeValue } from '../templates';
import { checkEngine, checkFolders, checkSqlite, diskWarnings, folderOf, notFound } from './backup-checks';
import {
  backupChecksScript,
  ENGINES,
  extensionOf,
  parseBackupChecks,
  pathsOf,
  SCRIPTS,
  sqliteDump,
  unitOf,
  type BackupChecks,
  type BackupChecksExtra,
} from './backup-read';
import { restore } from './backup-restore';
import { appDirectory } from './process';
import { heartbeatUnitOf, pingedBy } from './heartbeat-read';

// Backup timers (deploy Phase 4 plan §3.4, DEPLOY-41): a systemd timer, changed only through the change-set engine
// (previewed, approved, with Undo), that dumps one database into /var/backups/<exe>/<slug>/ (root's, 0700; each dump
// 0600) and keeps the newest `keep`. The unit runs the script as root, which dumps over the engine's own socket:
// root's unix_socket for MySQL and MariaDB, and `postgres` through runuser (peer authentication) for PostgreSQL. No
// request field takes a credential, so no unit or script can hold one; an engine whose admin login needs a password is
// refused (`backupNeedsSocketAuth`). Every value is checked against its format and refused (`unsafeValue`), never
// escaped.
//
// Before an install, a read-only script checks, as root: the dump tool, the socket login (by listing the databases, so
// a missing one is `backupDatabaseMissing`), and that the folders the script and the dumps go in are root's, written
// by no one else and not links (review of #343). An install, and Run now, warn `backupDiskLow` when the backups
// folder's disk has less free space than twice the backup's last dump (§3.4, 2.38.0). Undo is the job's own revert
// when a step fails, and `remove`: the timer disabled first, then its files, then systemd reloaded; the dumps stay
// unless `purge` (the destructive rung),
// which checks the folders it removes first, and also removes the dumps a plain remove kept. Run now starts the
// service without waiting (`--no-block`), so the dump never holds the Server's lock.
// The checks' script and deploy.backups.list's are backup-read.ts.
//
// A heartbeat that pings after the backup (deploy Phase 4 plan §3.5, areas/heartbeat.ts) is two lines of the backup's
// service, OnSuccess= and OnFailure= (systemd 249+): an install keeps the ones the live unit has, and the heartbeat
// area renders the service with or without them, from the database its live unit names.

type BackupRequest = Extract<ServerChangeRequest, { area: 'backup' }>;

// ── The service, and the heartbeat it pings ──────────────────────────────────────────────────────────────────────

/** A backup's service, pinging the heartbeat `heartbeat` (its slug) after each run when there is one. */
export function backupService(
  slug: string,
  database: string,
  heartbeat: string | null,
  sqliteFolder: string | null = null,
): string {
  const { script, folder } = pathsOf(slug);
  return fillTemplate(
    template('backup.service'),
    {
      slug,
      database,
      script,
      folder,
      // sqlite3 writes beside a file in WAL mode, even to read it; a file in a home folder needs that one seen.
      sqliteFolder: sqliteFolder === null ? '' : ` ${sqliteFolder}`,
      protectHome: sqliteFolder?.startsWith('/home/') === true ? 'read-only' : 'yes',
      ...(heartbeat === null ? {} : { heartbeat: heartbeatUnitOf(heartbeat) }),
    },
    { heartbeat: heartbeat !== null },
  );
}

/** A SQLite backup's file's folder, which its unit may write; null for the other engines. */
export const sqliteFolderOf = (path: string | null): string | null =>
  path === null ? null : path.slice(0, path.lastIndexOf('/'));

/** The SQLite folder a live unit may write (its ReadWritePaths= after the backup's own), when it is one. */
function liveSqliteFolder(body: string): string | null {
  const folder = /^ReadWritePaths=\S+ (\/\S+)$/m.exec(body)?.[1];
  return folder !== undefined && BackupSqlitePathSchema.safeParse(`${folder}/x.db`).success ? folder : null;
}

/** The heartbeat a backup's live service pings after it ends: its OnSuccess= line's, or null. */
export function heartbeatOf(live: LiveFile | undefined): string | null {
  if (live?.kind !== 'file') return null;
  const line = live.text.split('\n').find((text) => text.startsWith('OnSuccess='));
  return line === undefined ? null : pingedBy(line.slice('OnSuccess='.length));
}

/**
 * The backup `slug`'s service rendered again to ping `heartbeat` after it ends, or no heartbeat (null). NOT_FOUND for
 * a backup the Server doesn't have; `notManaged` for a unit {brand} didn't write, or one whose database it can't tell.
 */
export function pingAfter(
  slug: string,
  live: LiveFile | undefined,
  heartbeat: string | null,
  server: Server,
): PlannedFile {
  const { service } = pathsOf(slug);
  if (live === undefined || live.kind === 'absent') throw notFound(slug, server);
  const body = live.kind === 'file' ? parseManaged(live.text)?.body : undefined;
  const database =
    new RegExp(`^Description=Backup ${slug}: a dump of (\\S+)$`, 'm').exec(body ?? '')?.[1] ?? '';
  if (!BACKUP_DATABASE_PATTERN.test(database))
    throw refusal(
      'INVALID_INPUT',
      'notManaged',
      withBrand(`${service} on ${server.name} isn’t the unit {brand} wrote: it doesn’t change it`),
      'Install the backup again from the Backups tab, then try again.',
    );
  return rootFile(service, backupService(slug, database, heartbeat, liveSqliteFolder(body ?? '')));
}

// ── Planning ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** systemd's OnCalendar for a schedule the contract allows (the Server's own time zone). */
const calendarOf = (schedule: string): string =>
  schedule.startsWith('daily at ') ? `*-*-* ${schedule.slice('daily at '.length)}:00` : schedule;

/** A SQLite install's file, checked; null for the other engines, which take none (`unsafeValue` otherwise). */
function sqlitePathOf(request: Extract<BackupRequest, { action: 'install' }>): string | null {
  if (request.engine !== 'sqlite') {
    if (request.path !== undefined) throw unsafeValue('path');
    return null;
  }
  if (!BackupSqlitePathSchema.safeParse(request.path).success) throw unsafeValue('path');
  return request.path ?? null;
}

function install(
  request: Extract<BackupRequest, { action: 'install' }>,
  slug: string,
  { server, probe, live, inspected }: AreaInput<BackupRequest, BackupChecks>,
): AreaPlan {
  const engine = BACKUP_ENGINES.find((id) => id === request.engine);
  if (engine === undefined) throw unsafeValue('engine');
  const database = checked('database', request.database, BACKUP_DATABASE_PATTERN);
  const schedule = checked('schedule', request.schedule, BACKUP_SCHEDULE_PATTERN);
  const { keep } = request;
  if (!Number.isInteger(keep) || keep < 1 || keep > BACKUP_KEEP_MAX) throw unsafeValue('keep');
  // A SQLite backup names its file, and only a SQLite backup does (2.67.0).
  const path = sqlitePathOf(request);
  if (inspected === undefined) throw new Error('A backup is planned from what its checks read');
  if (engine === 'sqlite') checkSqlite(path ?? '', inspected, server);
  else checkEngine(engine, database, { server, probe, checks: inspected });
  const paths = pathsOf(slug);
  checkFolders(inspected, paths.folder, server);
  const values = { slug, database, schedule, script: paths.script, folder: paths.folder };
  const script = fillTemplate(
    template('backup.sh'),
    {
      ...values,
      engine,
      keep: String(keep),
      next: String(keep + 1),
      dump: engine === 'sqlite' ? sqliteDump(path ?? '') : ENGINES[engine].dump(database),
      extension: extensionOf(engine),
      pathSetting: path === null ? '' : ` path=${path}`,
    },
    { socket: engine !== 'sqlite', sqlite: engine === 'sqlite' },
  );
  const timer = `${unitOf(slug)}.timer`;
  return {
    riskClass: 'write',
    operations: [
      // The folders first, in the job's files step: the script's own goes before the script.
      command('other', 'install', '-d', '-m', '0755', '--', SCRIPTS),
      command('other', 'install', '-d', '-m', '0700', '--', paths.folder),
      { ...rootFile(paths.script, script), mode: '0755' },
      // A heartbeat that pings after it keeps doing so.
      rootFile(
        paths.service,
        backupService(slug, database, heartbeatOf(live.get(paths.service)), sqliteFolderOf(path)),
      ),
      rootFile(
        paths.timer,
        fillTemplate(template('backup.timer'), { ...values, calendar: calendarOf(schedule) }),
      ),
      command('reload', 'systemctl', 'daemon-reload'),
      command('enable', 'systemctl', 'enable', '--now', timer),
      // A timer that was running keeps its old schedule until it starts again.
      ...(live.get(paths.timer)?.kind === 'file' ? [command('restart', 'systemctl', 'restart', timer)] : []),
    ],
    ...diskWarnings(inspected, paths.folder),
  };
}

export const backup: AreaModule<BackupRequest, BackupChecks> = {
  reads(request) {
    const paths = pathsOf(checked('slug', request.slug, BACKUP_SLUG_PATTERN));
    const files = {
      start: [paths.service],
      install: [paths.script, paths.service, paths.timer],
      remove: [paths.script, paths.service, paths.timer, paths.restore],
      // A restore reads the backup's settings from its script, and runs as the app's user only artisan.
      restore: [paths.script, paths.restore],
    };
    return { paths: files[request.action], appUser: request.action === 'restore' };
  },

  async inspect({ request, environment, session, probe, privilege, signal }) {
    const engines = BACKUP_SQL_ENGINES.filter((engine) =>
      probe.services.some((service) => service.id === engine && service.installed),
    );
    const extra: BackupChecksExtra =
      request.action === 'restore' && environment !== null
        ? { restore: { slug: request.slug, app: appDirectory(environment) } }
        : request.action === 'install' && BackupSqlitePathSchema.safeParse(request.path).success
          ? { sqlite: request.path ?? '' }
          : {};
    const marker = newMarker();
    const output = await runRemote(
      session,
      backupChecksScript(marker, privilege, engines, extra),
      'check the database engines',
      {
        maxOutputBytes: 1024 * 1024,
        ...withSignal(signal),
      },
    );
    return parseBackupChecks(output, marker);
  },

  plan(input) {
    const { request, server, live, inspected } = input;
    const slug = checked('slug', request.slug, BACKUP_SLUG_PATTERN);
    if (request.action === 'install') return install(request, slug, input);
    if (request.action === 'restore') return restore(request, slug, input);
    const paths = pathsOf(slug);
    const timer = `${unitOf(slug)}.timer`;
    if (request.action === 'start') {
      const service = live.get(paths.service);
      if (service === undefined || service.kind === 'absent') throw notFound(slug, server);
      if (service.kind !== 'file' || parseManaged(service.text) === null)
        throw refusal(
          'INVALID_INPUT',
          'notManaged',
          withBrand(`${paths.service} on ${server.name} isn’t {brand}’s: it doesn’t run it`),
        );
      return {
        riskClass: 'execute',
        // Without waiting for the dump, which would hold the Server's lock: the listing says how it ended.
        operations: [command('start', 'systemctl', 'start', '--no-block', `${unitOf(slug)}.service`)],
        ...diskWarnings(inspected, paths.folder),
      };
    }
    const files = [paths.script, paths.service, paths.timer];
    const gone = files.every((path) => (live.get(path)?.kind ?? 'absent') === 'absent');
    if (request.purge) {
      if (inspected === undefined) throw new Error('A purge is planned from what its checks read');
      checkFolders(inspected, paths.folder, server, true);
    }
    const dumps =
      request.purge && inspected !== undefined && folderOf(inspected, paths.folder)?.kind === 'dir';
    if (gone && !dumps) throw notFound(slug, server);
    // A plain remove kept the dumps: the purge is their folder alone.
    if (gone)
      return { riskClass: 'destructive', operations: [command('remove', 'rm', '-rf', '--', paths.folder)] };
    const operations: PlannedOperation[] = [
      // Off first: systemctl disables a timer only while its file is there.
      ...(live.get(paths.timer)?.kind === 'file'
        ? [command('stop', 'systemctl', 'disable', '--now', timer)]
        : []),
      // The dumps go before the files: nothing brings them back, so a failed remove leaves the timer off.
      ...(request.purge ? [command('remove', 'rm', '-rf', '--', paths.folder)] : []),
      ...files.map((path) => rootFile(path, null)),
      // The script its last restore ran goes with it.
      ...(live.get(paths.restore)?.kind === 'file' ? [rootFile(paths.restore, null)] : []),
      command('reload', 'systemctl', 'daemon-reload'),
    ];
    return request.purge
      ? { riskClass: 'destructive', operations }
      : { riskClass: 'write', operations, warnings: ['dataStays'] };
  },
};
