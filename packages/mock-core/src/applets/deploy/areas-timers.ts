import { brand } from '@suite/brand';
import {
  BACKUP_BEFORE_RESTORE_MAX,
  suiteError,
  type BackupChangeRequest,
  type BackupEngine,
  type HeartbeatChangeRequest,
  type Server,
  type ServerBackup,
  type ServerBackupDump,
  type ServerChangeWarning,
  type ServerHeartbeat,
} from '@suite/contracts';

import { sha256Hex } from '#mock-core/runtime/hash';
import type { MockState } from '#mock-core/runtime/state';
import { command, fileOp, linkedEnvironment, writeFiles, type Planned } from './change-ops';
import { FAKE_DISK, type FakeMachine } from './machine';
import { refusal } from './refusals';
import { deployStore, type FakeBackup, type ServerTimers } from './store';
import type { Rendered } from './templates';

// Backup and heartbeat timers in the mock (deploy Phase 4 plan §3.4, §3.5): the units, timers and backup scripts a
// change set renders, and what applying them leaves on the fake Server. A dump runs as root by socket or peer
// authentication, so no file holds a credential; a heartbeat pings as a throwaway user from a root-only file that
// no change set shows. The heartbeat URLs live only in the store (deploy.heartbeats.setUrl), never in a change set.
// 2.67.0 (WP 15.28): a SQLite backup copies its file with sqlite3's online backup, as the file's owner; a restore runs
// a script of the backup's own that puts the app in maintenance mode, dumps the database as it is now into the
// `before-restore` dumps, then loads the dump.

const exe = brand.executableName;
const UNITS = '/etc/systemd/system';
const LIB = `/usr/local/lib/${exe}`;

const BACKUPS = `/var/backups/${exe}`;

const backupName = (slug: string) => `${exe}-backup-${slug}`;
const heartbeatName = (slug: string) => `${exe}-heartbeat-${slug}`;

/** A backup's files and folder, by its slug, as the core names them. */
const backupPaths = (slug: string) => ({
  script: `${LIB}/backup-${slug}.sh`,
  restore: `${LIB}/restore-${slug}.sh`,
  service: `${UNITS}/${backupName(slug)}.service`,
  timer: `${UNITS}/${backupName(slug)}.timer`,
  folder: `${BACKUPS}/${slug}`,
});
const urlKey = (serverId: string, slug: string) => `${serverId}\u0000${slug}`;
/** The core salts a heartbeat URL's digest per install; the mock's salt is fixed, since the digest never leaves it. */
const URL_SALT = 'mock-heartbeat-url';

export function timersOf(mock: MockState, serverId: string): ServerTimers {
  const { timers } = deployStore(mock);
  let found = timers.get(serverId);
  if (!found) {
    found = { backups: new Map(), heartbeats: new Map(), kept: new Map() };
    timers.set(serverId, found);
  }
  return found;
}

const onCalendar = (schedule: string): string =>
  schedule === 'hourly'
    ? 'hourly'
    : schedule === 'daily'
      ? 'daily'
      : `*-*-* ${schedule.slice('daily at '.length)}:00`;

const extensionOf = (backup: Pick<FakeBackup, 'engine'>): string =>
  backup.engine === 'sqlite' ? 'sqlite3.gz' : 'sql.gz';

/** The commands that dump the database, gzipped, to `to` (a shell word): the timer's script and a restore's. */
function dumpLines(backup: FakeBackup, to: string): string[] {
  const file = backup.path ?? '';
  if (backup.engine === 'sqlite')
    return [
      // As the core: the file's owner copies it into a folder of its own and writes the copy to stdout, so sqlite3 leaves
      // no file of root's beside it, and root opens no file the owner can change (review of #868).
      `runuser -u "$(stat -c %U -- '${file}')" -- bash -c 'd=$(mktemp -d) && sqlite3 -init /dev/null -- "$1" ".backup $d/copy" >/dev/null && cat -- "$d/copy"; s=$?; rm -rf -- "$d"; exit $s' _ '${file}' | gzip > ${to}`,
    ];
  return [
    `${
      backup.engine === 'postgresql'
        ? `runuser -u postgres -- pg_dump --no-owner -- '${backup.database}'`
        : `mysqldump --single-transaction --routines -- '${backup.database}'`
    } | gzip > ${to}`,
  ];
}

/** The backup's script, service and timer, in the order the core writes them. */
function backupFiles(slug: string, backup: FakeBackup, heartbeat: string | null): Rendered[] {
  const paths = backupPaths(slug);
  const service = [
    '[Unit]',
    `Description=${brand.name} backup of ${backup.database}`,
    ...(heartbeat === null
      ? []
      : [
          `OnSuccess=${heartbeatName(heartbeat)}.service`,
          `OnFailure=${heartbeatName(heartbeat)}-fail.service`,
        ]),
    '',
    '[Service]',
    'Type=oneshot',
    'User=root',
    `ExecStart=${paths.script}`,
    'Nice=10',
    'IOSchedulingClass=idle',
    'PrivateTmp=yes',
    'ProtectSystem=strict',
    'ProtectHome=yes',
    'NoNewPrivileges=yes',
    // sqlite3 writes beside a file in WAL mode, even to read it.
    `ReadWritePaths=${paths.folder}${backup.path === null ? '' : ` ${backup.path.slice(0, backup.path.lastIndexOf('/'))}`}`,
    '',
  ].join('\n');
  const timer = [
    '[Unit]',
    `Description=${brand.name} backup of ${backup.database}, on schedule`,
    '',
    '[Timer]',
    `OnCalendar=${onCalendar(backup.schedule)}`,
    'Persistent=true',
    'RandomizedDelaySec=10min',
    '',
    '[Install]',
    'WantedBy=timers.target',
    '',
  ].join('\n');
  const extension = extensionOf(backup);
  const script = [
    '#!/usr/bin/env bash',
    'set -Eeuo pipefail',
    'umask 077',
    `folder='${paths.folder}'`,
    `name="${backup.database}-$(date -u +%Y%m%d-%H%M%S).${extension}"`,
    ...dumpLines(backup, '"$folder/.partial-$name"'),
    'mv -- "$folder/.partial-$name" "$folder/$name"',
    `find "$folder" -maxdepth 1 -name '${backup.database}-*.${extension}' -printf '%T@ %p\\n' | sort -rn | tail -n +${backup.keep + 1} | cut -d' ' -f2- | xargs -r rm --`,
    '',
  ].join('\n');
  return [
    { path: paths.script, body: script, area: 'backup', mode: '0755' },
    { path: paths.service, body: service, area: 'backup', mode: '0644' },
    { path: paths.timer, body: timer, area: 'backup', mode: '0644' },
  ];
}

function heartbeatFiles(slug: string, every: number | null, after: string | null): Rendered[] {
  const service = (suffix: string) =>
    [
      '[Unit]',
      `Description=${brand.name} heartbeat ${slug}${suffix}`,
      '',
      '[Service]',
      'Type=oneshot',
      'DynamicUser=yes',
      `LoadCredential=ping:/etc/${exe}/heartbeat-${slug}${suffix}.conf`,
      'ExecStart=/usr/bin/curl --proto =https --proto-redir =https -fsS -m 10 --retry 3 -o /dev/null --config ${CREDENTIALS_DIRECTORY}/ping',
      'PrivateTmp=yes',
      'ProtectSystem=strict',
      'ProtectHome=yes',
      'NoNewPrivileges=yes',
      '',
    ].join('\n');
  const files: Rendered[] = [
    { path: `${UNITS}/${heartbeatName(slug)}.service`, body: service(''), area: 'heartbeat', mode: '0644' },
  ];
  if (after !== null)
    files.push({
      path: `${UNITS}/${heartbeatName(slug)}-fail.service`,
      body: service('-fail'),
      area: 'heartbeat',
      mode: '0644',
    });
  if (every !== null)
    files.push({
      path: `${UNITS}/${heartbeatName(slug)}.timer`,
      body: [
        '[Timer]',
        `OnUnitActiveSec=${every}min`,
        'OnBootSec=1min',
        '',
        '[Install]',
        'WantedBy=timers.target',
        '',
      ].join('\n'),
      area: 'heartbeat',
      mode: '0644',
    });
  return files;
}

const notFound = (what: string, slug: string) => suiteError('NOT_FOUND', `No ${what} ${slug} on this server`);

/** The mock's `huge` database last dumped this much, a test's stand-in for a large database. */
const HUGE_DUMP_BYTES = 30 * 1024 ** 3;

/**
 * 2.38.0 (deploy Phase 4 plan §3.4): the backup folder's disk has less free space than twice the last dump, the
 * backup's newest (or `huge`'s 30 GB).
 */
function diskLow(backup: Pick<FakeBackup, 'database' | 'dumps'>): boolean {
  const last = backup.database === 'huge' ? HUGE_DUMP_BYTES : (backup.dumps[0]?.bytes ?? 0);
  return last * 2 > FAKE_DISK.freeKb * 1024;
}

const ENGINES: Record<BackupEngine, { name: string; tool: string }> = {
  mysql: { name: 'MySQL', tool: 'mysqldump' },
  mariadb: { name: 'MariaDB', tool: 'mariadb-dump' },
  postgresql: { name: 'PostgreSQL', tool: 'pg_dump' },
  sqlite: { name: 'SQLite', tool: 'sqlite3' },
};

/**
 * As the core's checks: the engine is installed and running, has its dump tool, and its admin logs in by socket. A
 * SQLite backup needs sqlite3 and its file: the mock's has none under a folder named `missing`.
 */
function engineReady(machine: FakeMachine, engine: BackupEngine, path: string | null): void {
  const { name, tool } = ENGINES[engine];
  if (engine === 'sqlite') {
    if (machine.backupHost.noDumpTool.has(engine))
      throw refusal('INVALID_INPUT', 'toolMissing', `${tool} isn’t installed on this server`);
    if (path === null || path.includes('/missing/'))
      throw refusal('INVALID_INPUT', 'backupFileMissing', `${path ?? 'The file'} isn’t on this server`);
    return;
  }
  const service = machine.services.find((s) => s.id === engine);
  if (!service?.installed)
    throw refusal('INVALID_INPUT', 'toolMissing', `${name} isn’t installed on this server`);
  if (!service.active) throw refusal('INVALID_INPUT', 'toolMissing', `${name} isn’t running on this server`);
  if (machine.backupHost.noDumpTool.has(engine))
    throw refusal('INVALID_INPUT', 'toolMissing', `${tool} isn’t installed on this server`);
  if (machine.backupHost.passwordLogin.has(engine))
    throw refusal(
      'INVALID_INPUT',
      'backupNeedsSocketAuth',
      `${name}’s admin login on this server needs a password, and ${brand.name} never puts one in a timer`,
    );
}

/**
 * As the core: `notManaged` unless each folder is root's alone, those the script and the dumps go in before an install,
 * and those a purge's `rm -rf` runs in.
 */
function foldersSafe(machine: FakeMachine, folders: readonly string[], purge: boolean): void {
  const unsafe = folders.find((folder) => machine.backupHost.unsafeFolders.has(folder));
  if (unsafe !== undefined)
    throw refusal(
      'INVALID_INPUT',
      'notManaged',
      `${unsafe} on this server isn’t root’s alone: ${brand.name} ${purge ? 'removes nothing there' : 'puts no script root runs, or a dump, there'}`,
    );
}

export async function planBackup(
  mock: MockState,
  server: Server,
  machine: FakeMachine,
  request: BackupChangeRequest,
): Promise<Planned> {
  const timers = timersOf(mock, server.id);
  const { slug } = request;
  const paths = backupPaths(slug);
  const timer = `${backupName(slug)}.timer`;
  const heartbeatAfter = [...timers.heartbeats].find(([, h]) => h.after === slug)?.[0] ?? null;
  if (request.action === 'install') {
    engineReady(machine, request.engine, request.path ?? null);
    // The mock's engines hold the databases a test names, but not `missing`.
    if (request.database === 'missing')
      throw refusal(
        'INVALID_INPUT',
        'backupDatabaseMissing',
        `${request.engine} has no database ${request.database}`,
      );
    const backup: FakeBackup = {
      engine: request.engine,
      database: request.database,
      path: request.path ?? null,
      schedule: request.schedule,
      keep: request.keep,
      lastRun: timers.backups.get(slug)?.lastRun ?? null,
      dumps: timers.backups.get(slug)?.dumps ?? timers.kept.get(slug) ?? [],
      beforeRestore: timers.backups.get(slug)?.beforeRestore ?? [],
    };
    foldersSafe(machine, [LIB, BACKUPS, paths.folder], false);
    const files = backupFiles(slug, backup, heartbeatAfter);
    const operations = [
      // The folders first: the script's own goes before the script.
      command(machine, 'other', 'install', '-d', '-m', '0755', '--', LIB),
      command(machine, 'other', 'install', '-d', '-m', '0700', '--', paths.folder),
      ...(await Promise.all(files.map((file) => fileOp(machine, file, null)))),
      command(machine, 'reload', 'systemctl', 'daemon-reload'),
      command(machine, 'enable', 'systemctl', 'enable', '--now', timer),
      // A timer that was running keeps its old schedule until it starts again.
      ...(machine.files.has(paths.timer) ? [command(machine, 'restart', 'systemctl', 'restart', timer)] : []),
    ];
    return {
      operations,
      riskClass: 'write',
      warnings: diskLow(backup) ? ['backupDiskLow'] : [],
      serverReaches: [],
      effect: () => {
        writeFiles(machine, files, null);
        timers.backups.set(slug, backup);
        timers.kept.delete(slug);
      },
    };
  }
  const backup = timers.backups.get(slug);
  if (request.action === 'restore') {
    if (!backup) throw notFound('backup', slug);
    return planRestore(mock, server, machine, slug, backup, request);
  }
  const purge = request.action === 'remove' && request.purge;
  if (purge) foldersSafe(machine, [BACKUPS, paths.folder], true);
  // A plain remove kept the dumps (as the core since #403): the purge is their folder alone.
  if (!backup && purge && timers.kept.has(slug))
    return {
      operations: [command(machine, 'remove', 'rm', '-rf', '--', paths.folder)],
      riskClass: 'destructive',
      warnings: [],
      serverReaches: [],
      effect: () => void timers.kept.delete(slug),
    };
  if (!backup) throw notFound('backup', slug);
  if (request.action === 'start')
    return {
      // Without waiting for the dump, as the core: the listing says how it ended.
      operations: [
        command(machine, 'start', 'systemctl', 'start', '--no-block', `${backupName(slug)}.service`),
      ],
      riskClass: 'execute',
      warnings: diskLow(backup) ? ['backupDiskLow'] : [],
      serverReaches: [],
      effect: () => {
        const dump = newDump(mock, backup, 48_213_504);
        backup.dumps = [dump, ...backup.dumps].slice(0, backup.keep);
        backup.lastRun = { at: dump.at, ok: true };
      },
    };
  const files = backupFiles(slug, backup, null).map((file) => ({ path: file.path, remove: true as const }));
  const operations = [
    // Off first, then the dumps, which nothing brings back, then the files: the core's order.
    command(machine, 'stop', 'systemctl', 'disable', '--now', timer),
    ...(request.purge ? [command(machine, 'remove', 'rm', '-rf', '--', paths.folder)] : []),
    ...(await Promise.all(files.map((file) => fileOp(machine, file, null)))),
    command(machine, 'reload', 'systemctl', 'daemon-reload'),
  ];
  return {
    operations,
    riskClass: request.purge ? 'destructive' : 'write',
    warnings: request.purge ? [] : ['dataStays'],
    serverReaches: [],
    effect: () => {
      writeFiles(machine, files, null);
      timers.backups.delete(slug);
      if (request.purge) timers.kept.delete(slug);
      else timers.kept.set(slug, backup.dumps);
    },
  };
}

/** A dump the fake Server writes now: the database's name, the UTC time, and the engine's extension. */
function newDump(mock: MockState, backup: FakeBackup, bytes: number): ServerBackupDump {
  const at = mock.iso();
  const stamp = at.replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  return { name: `${backup.database}-${stamp}.${extensionOf(backup)}`, bytes, at };
}

/** One of the backup's dumps: its own, or (`beforeRestore`) one a restore took first. */
export function dumpOf(
  backup: FakeBackup,
  name: string,
  beforeRestore: boolean,
  server: Pick<Server, 'name'>,
): ServerBackupDump {
  const dump = (beforeRestore ? backup.beforeRestore : backup.dumps).find((found) => found.name === name);
  if (!dump) throw refusal('NOT_FOUND', 'backupDumpMissing', `${name} isn’t on ${server.name}`);
  return dump;
}

/** The commands that load a dump into the database, after emptying it, for the restore script. */
function loadOf(backup: FakeBackup): string[] {
  const db = backup.database;
  switch (backup.engine) {
    case 'sqlite':
      return [
        `gunzip -c -- "$1" | runuser -u "$(stat -c %U -- '${backup.path ?? ''}')" -- bash -c 'd=$(mktemp -d) && cat >"$d/copy" && sqlite3 -init /dev/null -- "$1" ".restore $d/copy"; s=$?; rm -rf -- "$d"; exit $s' _ '${backup.path ?? ''}'`,
      ];
    case 'postgresql':
      return [
        `runuser -u postgres -- psql -X -v ON_ERROR_STOP=1 -c 'DROP DATABASE IF EXISTS "${db}" WITH (FORCE)' -c 'CREATE DATABASE "${db}" OWNER "${db}"'`,
        `gunzip -c -- "$1" | runuser -u postgres -- psql -X -v ON_ERROR_STOP=1 --single-transaction -d '${db}'`,
      ];
    default:
      return [
        `mysql --no-defaults -e 'DROP DATABASE IF EXISTS \`${db}\`; CREATE DATABASE \`${db}\`'`,
        `gunzip -c -- "$1" | mysql --no-defaults -- '${db}'`,
      ];
  }
}

/**
 * As the core (2.67.0): the dump must be on the Server, and none of the backup's newer than it unless the user said to
 * restore it anyway; the environment's app shows Laravel's maintenance page while the script runs, which first dumps
 * the database as it is now into `before-restore`, and loads that back if the restore fails. A Project environment
 * whose deploy path ends in `-static` has no artisan in the mock.
 */
async function planRestore(
  mock: MockState,
  server: Server,
  machine: FakeMachine,
  slug: string,
  backup: FakeBackup,
  request: Extract<BackupChangeRequest, { action: 'restore' }>,
): Promise<Planned> {
  const dump = dumpOf(backup, request.dump, request.beforeRestore, server);
  const newer = [...backup.dumps, ...backup.beforeRestore].some((found) => found.at > dump.at);
  if (newer && !request.olderAnyway)
    throw refusal(
      'INVALID_INPUT',
      'restoreNewerDumps',
      `${slug} has a newer dump than ${dump.name}: restoring it loses that one’s changes too`,
    );
  const env = linkedEnvironment(mock, server, request);
  if (env.settings.path.endsWith('-static'))
    throw refusal(
      'INVALID_INPUT',
      'restoreNeedsLaravel',
      `${env.settings.path} has no artisan: its app can’t show a maintenance page while the restore runs`,
    );
  const paths = backupPaths(slug);
  const app = `${env.settings.path}/current`;
  const script = [
    '#!/usr/bin/env bash',
    `# Restores ${dump.name} into ${backup.database}, with ${env.projectId} · ${env.environmentKey} in maintenance mode`,
    'set -Eeuo pipefail',
    'umask 077',
    `folder='${paths.folder}'`,
    `dump="$folder/${request.beforeRestore ? 'before-restore/' : ''}${dump.name}"`,
    `before="$folder/before-restore/${backup.database}-$(date -u +%Y%m%d-%H%M%S).${extensionOf(backup)}"`,
    `artisan() { runuser -u deploy -- php '${app}/artisan' "$@"; }`,
    'artisan down --retry=60',
    'trap "artisan up" EXIT',
    'install -d -m 0700 -- "$folder/before-restore"',
    ...dumpLines(backup, '"$before.partial"'),
    'mv -- "$before.partial" "$before"',
    `load() {`,
    ...loadOf(backup).map((line) => `  ${line}`),
    '}',
    // A load that fails puts back the database as it was.
    'load "$dump" || { load "$before"; exit 1; }',
    '',
  ].join('\n');
  const file: Rendered = { path: paths.restore, body: script, area: 'backup', mode: '0700' };
  const warnings: ServerChangeWarning[] = [
    'restoreLosesChanges',
    ...(newer ? (['restoreOlderDump'] as const) : []),
    'restoreAppDown',
  ];
  return {
    operations: [await fileOp(machine, file, null), command(machine, 'other', paths.restore)],
    riskClass: 'destructive',
    warnings,
    serverReaches: [],
    effect: () => {
      writeFiles(machine, [file], null);
      backup.beforeRestore = [
        newDump(mock, backup, backup.dumps[0]?.bytes ?? 1_048_576),
        ...backup.beforeRestore,
      ];
    },
  };
}

export async function planHeartbeat(
  mock: MockState,
  serverId: string,
  machine: FakeMachine,
  request: HeartbeatChangeRequest,
): Promise<Planned> {
  const timers = timersOf(mock, serverId);
  const { slug } = request;
  const url = deployStore(mock).heartbeatUrls.get(urlKey(serverId, slug));
  if (request.action === 'install') {
    if (url === undefined)
      throw refusal('INVALID_INPUT', 'heartbeatUrlMissing', `Set heartbeat ${slug}’s URL first`);
    const after = request.after ?? null;
    const backup = after === null ? undefined : timers.backups.get(after);
    if (after !== null && !backup) throw notFound('backup', after);
    const every = request.every ?? null;
    const files = [
      ...heartbeatFiles(slug, every, after),
      // The backup's service pings it when it ends.
      ...(after !== null && backup
        ? backupFiles(after, backup, slug).filter((file) => file.path === backupPaths(after).service)
        : []),
    ];
    const operations = await Promise.all(files.map((file) => fileOp(machine, file, null)));
    operations.push(
      command(machine, 'reload', 'systemctl', 'daemon-reload'),
      ...(every === null
        ? []
        : [command(machine, 'enable', 'systemctl', 'enable', '--now', `${heartbeatName(slug)}.timer`)]),
    );
    return {
      operations,
      riskClass: 'write',
      warnings: [],
      serverReaches: [`${new URL(url).host}:443`],
      effect: () => {
        writeFiles(machine, files, null);
        // A replaced heartbeat keeps its last ping until it pings again.
        const lastPing = timers.heartbeats.get(slug)?.lastPing;
        timers.heartbeats.set(slug, { every, after, ...(lastPing === undefined ? {} : { lastPing }) });
      },
      // The URL this change set writes is the one the user saw it with (review of #394).
      bound: () =>
        sha256Hex(`${URL_SALT}\u0000${deployStore(mock).heartbeatUrls.get(urlKey(serverId, slug)) ?? ''}`),
    };
  }
  const heartbeat = timers.heartbeats.get(slug);
  if (!heartbeat) throw notFound('heartbeat', slug);
  if (request.action === 'start')
    return {
      operations: [command(machine, 'start', 'systemctl', 'start', `${heartbeatName(slug)}.service`)],
      riskClass: 'execute',
      warnings: [],
      serverReaches: url === undefined ? [] : [`${new URL(url).host}:443`],
      // Send a test ping: the fake check answers, so it got through.
      effect: () => {
        heartbeat.lastPing = { at: mock.iso(), ok: true, fail: false };
      },
    };
  const files = heartbeatFiles(slug, heartbeat.every, heartbeat.after).map((file) => ({
    path: file.path,
    remove: true as const,
  }));
  const operations = [
    ...(heartbeat.every === null
      ? []
      : [command(machine, 'stop', 'systemctl', 'disable', '--now', `${heartbeatName(slug)}.timer`)]),
    ...(await Promise.all(files.map((file) => fileOp(machine, file, null)))),
    command(machine, 'reload', 'systemctl', 'daemon-reload'),
  ];
  return {
    operations,
    riskClass: 'write',
    warnings: [],
    serverReaches: [],
    effect: () => {
      writeFiles(machine, files, null);
      timers.heartbeats.delete(slug);
      // Its URL goes once the remove succeeded, as the core forgets it (2.41.0, the review of #416).
      deployStore(mock).heartbeatUrls.delete(urlKey(serverId, slug));
    },
  };
}

/** When a schedule next fires, roughly: the mock's clock plus an hour or a day, or the next HH:MM. */
function nextRun(mock: MockState, schedule: string): string {
  const now = mock.now();
  if (schedule === 'hourly') return new Date(now.getTime() + 3_600_000).toISOString();
  if (schedule === 'daily') return new Date(now.getTime() + 86_400_000).toISOString();
  const [hours, minutes] = schedule.slice('daily at '.length).split(':').map(Number);
  const next = new Date(now);
  next.setUTCHours(hours ?? 0, minutes ?? 0, 0, 0);
  if (next <= now) next.setUTCDate(next.getUTCDate() + 1);
  return next.toISOString();
}

export function listBackups(mock: MockState, serverId: string): { backups: ServerBackup[] } {
  const timers = timersOf(mock, serverId);
  return {
    backups: [...timers.backups].map(([slug, backup]) => ({
      slug,
      engine: backup.engine,
      database: backup.database,
      path: backup.path,
      schedule: backup.schedule,
      keep: backup.keep,
      nextRunAt: nextRun(mock, backup.schedule),
      lastRun: backup.lastRun && { ...backup.lastRun },
      heartbeat: [...timers.heartbeats].find(([, h]) => h.after === slug)?.[0] ?? null,
      dumps: backup.dumps.map((dump) => ({ ...dump })),
      beforeRestore: backup.beforeRestore.slice(0, BACKUP_BEFORE_RESTORE_MAX).map((dump) => ({ ...dump })),
    })),
  };
}

export function listHeartbeats(mock: MockState, serverId: string): { heartbeats: ServerHeartbeat[] } {
  const { heartbeats } = timersOf(mock, serverId);
  const { heartbeatUrls } = deployStore(mock);
  const prefix = urlKey(serverId, '');
  const slugs = new Set([
    ...heartbeats.keys(),
    ...[...heartbeatUrls.keys()]
      .filter((key) => key.startsWith(prefix))
      .map((key) => key.slice(prefix.length)),
  ]);
  return {
    heartbeats: [...slugs].sort().map((slug) => {
      const url = heartbeatUrls.get(urlKey(serverId, slug));
      const heartbeat = heartbeats.get(slug);
      return {
        slug,
        host: url === undefined ? null : new URL(url).hostname,
        urlSet: url !== undefined,
        every: (heartbeat?.every ?? null) as ServerHeartbeat['every'],
        after: heartbeat?.after ?? null,
        installed: heartbeat !== undefined,
        ...(heartbeat?.lastPing === undefined ? {} : { lastPing: { ...heartbeat.lastPing } }),
      };
    }),
  };
}

/** deploy.heartbeats.setUrl: kept for the Server's heartbeat files, answered back to no one. */
export function setHeartbeatUrl(mock: MockState, serverId: string, slug: string, url: string): void {
  deployStore(mock).heartbeatUrls.set(urlKey(serverId, slug), url);
}

/**
 * The deploy scenario's shop-staging: a nightly MySQL backup of `shop` keeping seven, with three dumps, and a heartbeat
 * after it whose URL is set.
 */
export function seedTimers(mock: MockState, serverId: string, machine: FakeMachine): void {
  const timers = timersOf(mock, serverId);
  const day = 86_400_000;
  const now = mock.now().getTime();
  const dumps = [1, 2, 3].map((days) => {
    const at = new Date(now - days * day + 3_600_000).toISOString();
    return {
      name: `shop-${at.replace(/[-:]/g, '').replace('T', '-').slice(0, 15)}.sql.gz`,
      bytes: 48_000_000 - days * 1000,
      at,
    };
  });
  const backup: FakeBackup = {
    engine: 'mysql',
    database: 'shop',
    path: null,
    schedule: 'daily at 03:15',
    keep: 7,
    lastRun: { at: dumps[0]!.at, ok: true },
    dumps,
    beforeRestore: [],
  };
  timers.backups.set('shop', backup);
  // It pinged after the backup's last run.
  timers.heartbeats.set('shop', {
    every: null,
    after: 'shop',
    lastPing: { at: dumps[0]!.at, ok: true, fail: false },
  });
  deployStore(mock).heartbeatUrls.set(
    urlKey(serverId, 'shop'),
    'https://ping.example.com/0f3c5d7e-1b2a-4c3d-9e8f-7a6b5c4d3e2f',
  );
  writeFiles(
    machine,
    [...backupFiles('shop', backup, 'shop'), ...heartbeatFiles('shop', null, 'shop')],
    null,
  );
}
