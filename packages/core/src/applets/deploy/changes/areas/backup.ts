import { withBrand } from '@suite/brand';
import {
  BACKUP_DATABASE_PATTERN,
  BACKUP_SQL_ENGINES,
  BACKUP_KEEP_MAX,
  BACKUP_SCHEDULE_PATTERN,
  BACKUP_SLUG_PATTERN,
  suiteError,
  type BackupSqlEngine,
  type Server,
  type ServerChangeRequest,
  type ServerProbe,
} from '@suite/contracts';

import { refusal } from '#core/applets/deploy/refusals';
import { notImplemented } from '#core/services';
import { newMarker, runRemote, withSignal } from '#core/servers/remote';
import type { AreaInput, AreaModule, AreaPlan, PlannedFile, PlannedOperation } from '../area';
import { parseManaged } from '../header';
import type { LiveFile } from '../read';
import { checked, command, fillTemplate, rootFile, template, unsafeValue } from '../templates';
import {
  backupChecksScript,
  BACKUPS,
  ENGINES,
  parseBackupChecks,
  pathsOf,
  SCRIPTS,
  unitOf,
  type BackupChecks,
  type FolderState,
} from './backup-read';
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

/**
 * A backup's folder as the checks saw it: root lists the backups folder's entries, so one a whole listing doesn't
 * name isn't there, nor is any under a backups folder that is absent. undefined when the checks can't tell.
 */
function folderOf(checks: BackupChecks, folder: string): FolderState | undefined {
  const parent = checks.folders.get(BACKUPS);
  const listedInFull = parent?.kind === 'dir' && checks.listed === 'yes';
  return (
    checks.folders.get(folder) ?? (parent?.kind === 'absent' || listedInFull ? { kind: 'absent' } : undefined)
  );
}

/**
 * INVALID_INPUT `notManaged` unless each folder is absent, or root's alone and no link: those the script and the dumps
 * go in before an install, and those the purge's `rm -rf` runs in (review of #403).
 */
function checkFolders(checks: BackupChecks, folder: string, server: Server, purge = false): void {
  for (const [path, state] of [
    ...(purge ? [] : [[SCRIPTS, checks.folders.get(SCRIPTS)] as const]),
    [BACKUPS, checks.folders.get(BACKUPS)],
    [folder, folderOf(checks, folder)],
  ] as const) {
    const why =
      state === undefined
        ? 'not readable in full'
        : state.kind === 'link'
          ? 'a link'
          : state.kind === 'other'
            ? 'not a folder'
            : state.kind === 'dir' && state.uid !== 0
              ? 'not root’s'
              : state.kind === 'dir' && (state.mode & 0o022) !== 0
                ? 'writable by other users'
                : null;
    if (why !== null)
      throw refusal(
        'INVALID_INPUT',
        'notManaged',
        withBrand(
          purge
            ? `${path} on ${server.name} is ${why}: {brand} removes nothing there`
            : `${path} on ${server.name} is ${why}: {brand} puts no script root runs, or a dump, there`,
        ),
        'Make it a folder of root’s that only root writes, or remove it, then try again.',
      );
  }
}

/** The engine is installed and running, dumps over its socket, and has the database. */
function checkEngine(
  engine: BackupSqlEngine,
  database: string,
  { server, probe, checks }: { server: Server; probe: ServerProbe; checks: BackupChecks },
): void {
  const { name, tool } = ENGINES[engine];
  const service = probe.services.find((found) => found.id === engine);
  if (!service?.installed)
    throw refusal(
      'INVALID_INPUT',
      'toolMissing',
      `${name} isn’t installed on ${server.name}`,
      'Install it from the Services tab, or choose the engine the Server runs.',
    );
  if (!service.active)
    throw refusal(
      'INVALID_INPUT',
      'toolMissing',
      `${name} isn’t running on ${server.name}`,
      'Start it from the Services tab, then try again.',
    );
  const found = checks.engines[engine];
  if (!found.tool) throw refusal('INVALID_INPUT', 'toolMissing', `${tool} isn’t installed on ${server.name}`);
  if (!found.auth)
    throw refusal(
      'INVALID_INPUT',
      'backupNeedsSocketAuth',
      withBrand(
        `${name}’s admin login on ${server.name} needs a password, and {brand} never puts one in a timer`,
      ),
      engine === 'postgresql'
        ? 'Let postgres log in by peer authentication (pg_hba.conf’s `local all postgres peer`), then try again.'
        : `Let root log in through the socket (${engine === 'mysql' ? 'auth_socket' : 'unix_socket'}), then try again. ` +
            'A password in /root/.my.cnf doesn’t count: the timer can’t read root’s home.',
    );
  if (!found.databases.has(database))
    throw refusal(
      'INVALID_INPUT',
      'backupDatabaseMissing',
      `${name} on ${server.name} has no database ${database}`,
    );
}

/**
 * `backupDiskLow` when the folder's disk has less free space than twice its last dump, as the checks read them: the
 * next dump needs room beside the last one until the old one goes. Nothing when either is unknown.
 */
function diskWarnings(checks: BackupChecks | undefined, folder: string): Pick<AreaPlan, 'warnings'> {
  const last = checks?.lastDumps.get(folder);
  const freeKb = checks?.freeKb ?? null;
  return last !== undefined && freeKb !== null && last * 2 > freeKb * 1024
    ? { warnings: ['backupDiskLow'] }
    : {};
}

const notFound = (slug: string, server: Server) =>
  suiteError('NOT_FOUND', `No backup ${slug} on ${server.name}`);

// ── The service, and the heartbeat it pings ──────────────────────────────────────────────────────────────────────

/** A backup's service, pinging the heartbeat `heartbeat` (its slug) after each run when there is one. */
export function backupService(slug: string, database: string, heartbeat: string | null): string {
  const { script, folder } = pathsOf(slug);
  return fillTemplate(
    template('backup.service'),
    {
      slug,
      database,
      script,
      folder,
      ...(heartbeat === null ? {} : { heartbeat: heartbeatUnitOf(heartbeat) }),
    },
    { heartbeat: heartbeat !== null },
  );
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
  return rootFile(service, backupService(slug, database, heartbeat));
}

// ── Planning ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** systemd's OnCalendar for a schedule the contract allows (the Server's own time zone). */
const calendarOf = (schedule: string): string =>
  schedule.startsWith('daily at ') ? `*-*-* ${schedule.slice('daily at '.length)}:00` : schedule;

function install(
  request: Extract<BackupRequest, { action: 'install' }>,
  slug: string,
  { server, probe, live, inspected }: AreaInput<BackupRequest, BackupChecks>,
): AreaPlan {
  if (request.engine === 'sqlite') throw notImplemented('SQLite backups', '15.28');
  const engine = BACKUP_SQL_ENGINES.find((id) => id === request.engine);
  if (engine === undefined) throw unsafeValue('engine');
  const database = checked('database', request.database, BACKUP_DATABASE_PATTERN);
  const schedule = checked('schedule', request.schedule, BACKUP_SCHEDULE_PATTERN);
  const { keep } = request;
  if (!Number.isInteger(keep) || keep < 1 || keep > BACKUP_KEEP_MAX) throw unsafeValue('keep');
  if (inspected === undefined) throw new Error('A backup is planned from what its checks read');
  checkEngine(engine, database, { server, probe, checks: inspected });
  const paths = pathsOf(slug);
  checkFolders(inspected, paths.folder, server);
  const values = { slug, database, schedule, script: paths.script, folder: paths.folder };
  const script = fillTemplate(template('backup.sh'), {
    ...values,
    engine,
    keep: String(keep),
    next: String(keep + 1),
    dump: ENGINES[engine].dump(database),
  });
  const timer = `${unitOf(slug)}.timer`;
  return {
    riskClass: 'write',
    operations: [
      // The folders first, in the job's files step: the script's own goes before the script.
      command('other', 'install', '-d', '-m', '0755', '--', SCRIPTS),
      command('other', 'install', '-d', '-m', '0700', '--', paths.folder),
      { ...rootFile(paths.script, script), mode: '0755' },
      // A heartbeat that pings after it keeps doing so.
      rootFile(paths.service, backupService(slug, database, heartbeatOf(live.get(paths.service)))),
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
    return {
      paths: request.action === 'start' ? [paths.service] : [paths.script, paths.service, paths.timer],
      appUser: false,
    };
  },

  async inspect({ session, probe, privilege, signal }) {
    const engines = BACKUP_SQL_ENGINES.filter((engine) =>
      probe.services.some((service) => service.id === engine && service.installed),
    );
    const marker = newMarker();
    const output = await runRemote(
      session,
      backupChecksScript(marker, privilege, engines),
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
    if (request.action === 'restore') throw notImplemented('Restoring a backup', '15.28');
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
      command('reload', 'systemctl', 'daemon-reload'),
    ];
    return request.purge
      ? { riskClass: 'destructive', operations }
      : { riskClass: 'write', operations, warnings: ['dataStays'] };
  },
};
