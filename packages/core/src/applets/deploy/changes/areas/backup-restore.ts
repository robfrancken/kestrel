import {
  BACKUP_DUMP_NAME_PATTERN,
  type ServerBackupDump,
  type ServerChangeRequest,
  type ServerChangeWarning,
} from '@suite/contracts';

import { refusal } from '#core/applets/deploy/refusals';
import { shellQuote } from '#core/util/shell-quote';
import type { AreaInput, AreaPlan } from '../area';
import { checked, command, fillTemplate, rootFile, template } from '../templates';
import { checkEngine, checkFolders, notFound } from './backup-checks';
import { ENGINES, extensionOf, pathsOf, settingsOf, sqliteDump, type BackupChecks } from './backup-read';
import { processContext } from './process';

// A restore (WP 15.28, 2.67.0): one of a backup's dumps loaded back into its database, by a script the change set
// shows whole and the job runs as root (`/usr/local/lib/<exe>/restore-<slug>.sh`, the backup's own). The script puts
// the Project environment's Laravel app into maintenance mode (`artisan down`, `artisan up` again on every way out),
// dumps the database as it is now into the backup's `before-restore/` folder (outside its `keep` count, so a restore
// can be undone by restoring that dump), then empties the database and loads the dump; when loading fails, it loads
// the dump it just took. The engine and the database come from the backup's live script, never the request.
//
// The plan refuses a dump the backup doesn't have (`backupDumpMissing`), one older than any of its other dumps unless
// the user said to restore it anyway (`restoreNewerDumps`), a live release with no artisan (`restoreNeedsLaravel`),
// and a backups disk that can't hold the dump it takes first (`restoreDiskLow`). A restore is destructive: typed on
// production. A SQLite file is loaded with sqlite3's own `.restore`, as the file's owner, into the file the app has open.

type RestoreRequest = Extract<ServerChangeRequest, { area: 'backup'; action: 'restore' }>;
type BackupRequest = Extract<ServerChangeRequest, { area: 'backup' }>;

const NAMES = { mysql: 'MySQL', mariadb: 'MariaDB', postgresql: 'PostgreSQL', sqlite: 'SQLite' } as const;

/** The dump it names, from the backup's own or the ones restores took first; `backupDumpMissing` otherwise. */
function dumpOf(
  request: RestoreRequest,
  facts: NonNullable<BackupChecks['restore']>,
  server: AreaInput<BackupRequest>['server'],
) {
  const name = checked('dump', request.dump, BACKUP_DUMP_NAME_PATTERN);
  const dump = (request.beforeRestore ? facts.beforeRestore : facts.dumps).find(
    (found) => found.name === name,
  );
  if (dump === undefined)
    throw refusal('NOT_FOUND', 'backupDumpMissing', `${name} isn’t on ${server.name} any more`);
  return dump;
}

/** The free KiB the backups disk needs for the dump a restore takes first: as large as its largest dump, in KiB. */
const neededKb = (dumps: readonly ServerBackupDump[]): number =>
  Math.ceil(Math.max(0, ...dumps.map((dump) => dump.bytes)) / 1024);

export function restore(
  request: RestoreRequest,
  slug: string,
  input: AreaInput<BackupRequest, BackupChecks>,
): AreaPlan {
  const { server, probe, live, inspected, environment, appUser } = input;
  const paths = pathsOf(slug);
  const script = live.get(paths.script);
  const settings = script?.kind === 'file' ? settingsOf(script.text) : null;
  if (settings === null) throw notFound(slug, server);
  if (inspected?.restore === undefined || environment === null)
    throw new Error('A restore is planned from what its checks read, for a Project environment');
  checkFolders(inspected, paths.folder, server);
  const facts = inspected.restore;
  const dump = dumpOf(request, facts, server);
  const newer = [...facts.dumps, ...facts.beforeRestore].some((found) => found.at > dump.at);
  if (newer && !request.olderAnyway)
    throw refusal(
      'INVALID_INPUT',
      'restoreNewerDumps',
      `${slug} has a dump newer than ${dump.name} on ${server.name}: restoring it loses that one’s changes too`,
    );
  if (!facts.artisan)
    throw refusal(
      'INVALID_INPUT',
      'restoreNeedsLaravel',
      `${environment.settings.path} on ${server.name} has no artisan, so its app can’t show a maintenance page while the restore runs`,
    );
  const { engine, database, path } = settings;
  if (engine !== 'sqlite') checkEngine(engine, database, { server, probe, checks: inspected });
  const need = neededKb([...facts.dumps, ...facts.beforeRestore]);
  if (inspected.freeKb !== null && need > inspected.freeKb)
    throw refusal(
      'INVALID_INPUT',
      'restoreDiskLow',
      `The backups folder’s disk on ${server.name} has ${inspected.freeKb} KiB free, and the dump a restore takes first needs about ${need} KiB`,
      'Free some space, or remove older dumps, then try again.',
    );
  const app = processContext(environment, appUser);
  const body = fillTemplate(
    template('restore.sh'),
    {
      name: dump.name,
      database,
      engineName: NAMES[engine],
      app: shellQuote(app.directory),
      artisan: shellQuote(`${app.directory}/artisan`),
      user: shellQuote(app.user),
      binPath: shellQuote(app.binPath),
      folder: shellQuote(paths.folder),
      dumpPath: `${request.beforeRestore ? 'before-restore/' : ''}${dump.name}`,
      extension: extensionOf(engine),
      dump: engine === 'sqlite' ? sqliteDump(path ?? '') : ENGINES[engine].dump(database),
      client: engine === 'mariadb' ? 'mariadb' : 'mysql',
      file: shellQuote(path ?? ''),
    },
    {
      mysql: engine === 'mysql' || engine === 'mariadb',
      postgresql: engine === 'postgresql',
      sqlite: engine === 'sqlite',
    },
  );
  const warnings: ServerChangeWarning[] = [
    'restoreLosesChanges',
    ...(newer ? (['restoreOlderDump'] as const) : []),
    'restoreAppDown',
  ];
  return {
    riskClass: 'destructive',
    operations: [{ ...rootFile(paths.restore, body), mode: '0755' }, command('other', paths.restore)],
    warnings,
  };
}
