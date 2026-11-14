import { withBrand } from '@suite/brand';
import { suiteError, type BackupSqlEngine, type Server, type ServerProbe } from '@suite/contracts';

import { refusal } from '#core/applets/deploy/refusals';
import type { AreaPlan } from '../area';
import { BACKUPS, ENGINES, SCRIPTS, type BackupChecks, type FolderState } from './backup-read';

// The backup area's checks of what backup-read.ts read (deploy Phase 4 plan §3.4; WP 15.28), shared by an install,
// a remove's purge and a restore (backup.ts, backup-restore.ts): the folders, the engine and its socket login, a SQLite
// backup's tool and file, and the disk. Each refuses with the reason the window words.

/**
 * A backup's folder as the checks saw it: root lists the backups folder's entries, so one a whole listing doesn't
 * name isn't there, nor is any under a backups folder that is absent. undefined when the checks can't tell.
 */
export function folderOf(checks: BackupChecks, folder: string): FolderState | undefined {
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
export function checkFolders(checks: BackupChecks, folder: string, server: Server, purge = false): void {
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
export function checkEngine(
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
export function diskWarnings(checks: BackupChecks | undefined, folder: string): Pick<AreaPlan, 'warnings'> {
  const last = checks?.lastDumps.get(folder);
  const freeKb = checks?.freeKb ?? null;
  return last !== undefined && freeKb !== null && last * 2 > freeKb * 1024
    ? { warnings: ['backupDiskLow'] }
    : {};
}

export const notFound = (slug: string, server: Server) =>
  suiteError('NOT_FOUND', `No backup ${slug} on ${server.name}`);

/**
 * A SQLite backup's tool and file, as the checks read them: sqlite3 is there, and the file is a plain file of an app's
 * own, never root's (root's file isn't an app's database, and sqlite3 copies it as its owner) nor a link.
 */
export function checkSqlite(path: string, checks: BackupChecks, server: Server): void {
  const found = checks.sqlite;
  if (found?.tool !== true)
    throw refusal(
      'INVALID_INPUT',
      'toolMissing',
      `sqlite3 isn’t installed on ${server.name}`,
      'Install the sqlite3 package on the server, then try again.',
    );
  const why =
    found.file === null
      ? 'isn’t there'
      : found.file.type !== 'file'
        ? 'isn’t a plain file'
        : found.file.owner === 'root'
          ? 'is root’s'
          : null;
  if (why !== null)
    throw refusal(
      'INVALID_INPUT',
      'backupFileMissing',
      withBrand(`${path} on ${server.name} ${why}: {brand} copies an app’s own database file only`),
    );
}
