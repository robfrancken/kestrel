import { brand } from '@suite/brand';
import {
  BACKUP_BEFORE_RESTORE_MAX,
  BACKUP_DATABASE_PATTERN,
  BACKUP_DUMP_NAME_PATTERN,
  BACKUP_ENGINES,
  BACKUP_SQL_ENGINES,
  BACKUP_KEEP_MAX,
  BACKUP_SLUG_PATTERN,
  BACKUPS_MAX,
  BackupSqlitePathSchema,
  ServerBackupSchema,
  type BackupEngine,
  type BackupSqlEngine,
  type ServerBackup,
  type ServerBackupDump,
} from '@suite/contracts';
import type { SshSession } from '@suite/ssh';

import { rootFunction } from '#core/servers/root-reads';
import type { RootPrivilege } from '#core/applets/deploy/jobs/privilege';
import { framedLines } from '#core/servers/frame';
import { newMarker, runRemote, withSignal } from '#core/servers/remote';
import { shellQuote } from '#core/util/shell-quote';
import { pingedBy } from './heartbeat-read';
import { unixTime } from './unit-state';

// What the backup area (backup.ts) reads from the Server, read-only (deploy Phase 4 plan §3.4): the checks before an
// install, as root (the dump tool, the socket login by listing the databases, the folders the script and the dumps
// go in, and each backup folder's newest dump), with the free space on the backups folder's disk as the login's `df`
// sees it, and deploy.backups.list (the timers, their scripts' settings line, systemd's next and last run, and root's
// `find` of each backup's folder). Each script inserts nothing but fixed text and shellQuote'd values; its output is
// framed with a random marker, cut on the Server and parsed strictly here: it is the Server's own.
// WP 15.28: a SQLite backup's checks add sqlite3 and its file (its owner and type, as root sees them, never following a
// link), and a restore's add the backup's dumps with their times, the dumps restores took first (`before-restore/`), and
// whether the environment's live release has artisan. The listing names `.sqlite3.gz` dumps and the `before-restore` ones.

const exe = brand.executableName;
export const SCRIPTS = `/usr/local/lib/${exe}`;
export const BACKUPS = `/var/backups/${exe}`;
/** The most folders the checks report under BACKUPS, and databases per engine. */
const FOLDERS_MAX = 100;
const DATABASES_MAX = 1000;
const DUMPS_READ_MAX = 200;

export const unitOf = (slug: string): string => `${exe}-backup-${slug}`;

/** A backup's files and folder, by its slug: `restore` is the script its last restore ran, `before` its first dumps. */
export function pathsOf(slug: string) {
  return {
    script: `${SCRIPTS}/backup-${slug}.sh`,
    restore: `${SCRIPTS}/restore-${slug}.sh`,
    service: `/etc/systemd/system/${unitOf(slug)}.service`,
    timer: `/etc/systemd/system/${unitOf(slug)}.timer`,
    folder: `${BACKUPS}/${slug}`,
    before: `${BACKUPS}/${slug}/before-restore`,
  };
}

/** A dump's file name ends with its engine's: a SQLite file's copy, or SQL. */
export const extensionOf = (engine: BackupEngine): string => (engine === 'sqlite' ? 'sqlite3.gz' : 'sql.gz');

/**
 * SQLite's dump (WP 15.28): sqlite3's online backup, run wholly as the file's owner (root's would leave a `-wal` or
 * `-shm` of root's beside it, which the app couldn't open). The owner backs the file up into a temporary folder of its
 * own and writes the copy to stdout, which root only reads, like the other engines' dumps: root opens no file the
 * owner can change (review of #868). sqlite3 reads no `~/.sqliterc`, which could print into the dump.
 */
const SQLITE_OWNER_DUMP =
  'd=$(mktemp -d) && sqlite3 -init /dev/null -- "$1" ".backup $d/copy" >/dev/null && cat -- "$d/copy"; ' +
  's=$?; rm -rf -- "$d"; exit $s';
export const sqliteDump = (path: string): string => {
  const db = shellQuote(path);
  return `runuser -u "$(stat -c %U -- ${db})" -- bash -c ${shellQuote(SQLITE_OWNER_DUMP)} _ ${db}`;
};

/**
 * Each engine: its name for people, its dump tool, the dump the script runs, and the socket login the checks try. The
 * MySQL and MariaDB logins ignore option files (`--no-defaults`): under sudo, a password in /root/.my.cnf would pass,
 * though the timer's unit can't read root's home (`ProtectHome=yes`), so its dump would fail (review of #403).
 */
export const ENGINES: Record<
  BackupSqlEngine,
  { name: string; tool: string; dump: (database: string) => string; login: string }
> = {
  mysql: {
    name: 'MySQL',
    tool: 'mysqldump',
    dump: (database) => `mysqldump --single-transaction --routines --events ${database}`,
    login: `mysql --no-defaults --connect-timeout=10 -NBe 'show databases'`,
  },
  mariadb: {
    name: 'MariaDB',
    tool: 'mariadb-dump',
    dump: (database) => `mariadb-dump --single-transaction --routines --events ${database}`,
    login: `mariadb --no-defaults --connect-timeout=10 -NBe 'show databases'`,
  },
  postgresql: {
    name: 'PostgreSQL',
    tool: 'pg_dump',
    dump: (database) => `runuser -u postgres -- pg_dump ${database}`,
    login: `runuser -u postgres -- psql -XAtq -c 'select datname from pg_database where datallowconn'`,
  },
};

// ── The checks before an install ─────────────────────────────────────────────────────────────────────────────────

/** A folder as the checks saw it, without following a link: `dir` with its owner's uid and its mode. */
export type FolderState = { kind: 'absent' | 'link' | 'other' } | { kind: 'dir'; uid: number; mode: number };

export interface BackupChecks {
  engines: Record<BackupSqlEngine, { tool: boolean; auth: boolean; databases: Set<string> }>;
  /** {brand}'s scripts folder, its backups folder, and the backup folders in it. */
  folders: Map<string, FolderState>;
  /**
   * How root's listing of the backups folder went: `yes` in full, `cut` past FOLDERS_MAX entries, `no` when it failed;
   * null when it wasn't listed (not a folder, or a link). A folder missing from a listing that isn't `yes` may be there.
   */
  listed: 'yes' | 'no' | 'cut' | null;
  /** The KiB free on the backups folder's disk (or the nearest folder above it that exists); null when df didn't say. */
  freeKb: number | null;
  /** Each backup folder's newest dump, in bytes. */
  lastDumps: Map<string, number>;
  /** A SQLite backup's tool and file: its owner and type as root sees it (`link` without following it), or null. */
  sqlite?: { tool: boolean; file: { owner: string; type: 'file' | 'link' | 'other' } | null };
  /** A restore's: the backup's dumps, the dumps restores took first, and whether the live release has artisan. */
  restore?: { dumps: ServerBackupDump[]; beforeRestore: ServerBackupDump[]; artisan: boolean };
}

/** What a SQLite backup's or a restore's checks read beyond an install's (backup.ts's inspect). */
export interface BackupChecksExtra {
  sqlite?: string;
  restore?: { slug: string; app: string };
}

/** find's names of a dump of either kind. */
const DUMP_NAMES = `\\( -name '*.sql.gz' -o -name '*.sqlite3.gz' \\)`;

/** Root's find of a folder's dumps, each said as `<key> <name> <bytes> <mtime>`; nothing when it isn't there. */
const dumpLines = (key: string, folder: string): string[] => [
  `r find ${shellQuote(folder)} -maxdepth 1 -type f ${DUMP_NAMES} -printf '%f\\037%s\\037%T@\\n' 2>/dev/null | ` +
    `head -n ${DUMPS_READ_MAX} | ${PLAIN} | while IFS= read -r d; do say ${key} "$d"; done`,
];

/** The checks script's first line, so tests can tell it apart. */
export const BACKUP_CHECKS_HEADER = '# backup checks (read-only)';

const SAY = `say() { local IFS=$'\\037'; printf '\\036%s\\037%s\\n' "$K" "$*"; }`;
const asRoot = (root: RootPrivilege): string => rootFunction(root, 'kept');
/** Drops every control character but the line break, so no value read can frame a line of its own. */
const PLAIN = `tr -d '\\000-\\011\\013-\\036\\177'`;

/**
 * Reads, as root: the folders, then for each engine the probe found installed its dump tool and whether root (or
 * postgres, by peer authentication) logs in over the socket, by listing its databases. Changes nothing. Root lists the
 * backups folder (never the login, which may not read it), unless it is a link: each entry NUL-terminated, then an
 * empty one that only a whole listing ends with, so a listing cut short or failed is told apart from an empty one.
 * Root's find then names each backup folder's newest dump and its size (find follows no link), and the login's df the
 * space free where the dumps go (§3.4: a dump needs room for itself beside the last one).
 */
export function backupChecksScript(
  marker: string,
  root: RootPrivilege,
  engines: readonly BackupSqlEngine[],
  extra: BackupChecksExtra = {},
): string {
  const { sqlite, restore } = extra;
  if (sqlite !== undefined && !BackupSqlitePathSchema.safeParse(sqlite).success)
    throw new Error('A SQLite backup’s file is checked against its pattern');
  if (restore !== undefined && !BACKUP_SLUG_PATTERN.test(restore.slug))
    throw new Error('A restore’s backup is checked against its pattern');
  return [
    BACKUP_CHECKS_HEADER,
    `K=${shellQuote(marker)}; X=${shellQuote(exe)}`,
    'PATH="$PATH:/usr/local/sbin:/usr/sbin:/sbin"',
    'shopt -s nullglob',
    SAY,
    asRoot(root),
    `folder() { case "$1" in *[[:cntrl:]]*) return ;; esac; if r test -L "$1"; then say folder "$1" link; ` +
      `elif ! r test -e "$1"; then say folder "$1" absent; ` +
      `elif r test -d "$1"; then say folder "$1" dir "$(r stat -c '%u %a' -- "$1")"; else say folder "$1" other; fi; }`,
    `folder ${shellQuote(SCRIPTS)}`,
    `folder ${shellQuote(BACKUPS)}`,
    `B=${shellQuote(BACKUPS)}`,
    'if r test -d "$B" && ! r test -L "$B"; then',
    '  n=0; listed=no',
    "  while IFS= read -r -d '' e; do",
    '    if [ -z "$e" ]; then listed=yes; break; fi',
    `    n=$((n + 1)); if [ "$n" -gt ${FOLDERS_MAX} ]; then listed=cut; break; fi`,
    '    folder "$B/$e"',
    `  done < <(r find "$B" -mindepth 1 -maxdepth 1 -printf '%f\\0' 2>/dev/null && printf '\\0')`,
    '  say listed "$listed"',
    `  r find "$B" -mindepth 2 -maxdepth 2 -type f ${DUMP_NAMES} -printf '%h\\037%T@\\037%s\\n' 2>/dev/null | ` +
      `awk -F $'\\037' '{ if (!($1 in t) || $2 + 0 > t[$1] + 0) { t[$1] = $2; s[$1] = $3 } } ` +
      `END { for (h in t) printf "%s\\037%s\\n", h, s[h] }' | head -n ${FOLDERS_MAX} | ${PLAIN} | ` +
      'while IFS= read -r d; do say dump "$d"; done',
    'fi',
    `nearest() { local d=$1; while [ ! -d "$d" ]; do d=$(dirname -- "$d"); done; printf '%s' "$d"; }`,
    `say disk "$(df -Pk -- "$(nearest "$B")" 2>/dev/null | awk 'NR==2 {print $4}')"`,
    ...engines.flatMap((engine) => {
      const { tool, login } = ENGINES[engine];
      return [
        `if command -v ${tool} >/dev/null 2>&1; then say tool ${engine} yes; else say tool ${engine} no; fi`,
        `if out=$(r timeout 20 ${login} 2>/dev/null); then say auth ${engine} yes; ` +
          `printf '%s\\n' "$out" | head -n ${DATABASES_MAX} | ${PLAIN} | while IFS= read -r db; do say db ${engine} "$db"; done; ` +
          `else say auth ${engine} no; fi`,
      ];
    }),
    ...(sqlite === undefined
      ? []
      : [
          `if command -v sqlite3 >/dev/null 2>&1; then say sqlite tool yes; else say sqlite tool no; fi`,
          `f=${shellQuote(sqlite)}`,
          `if r test -L "$f"; then say sqlite file root link; ` +
            `elif r test -f "$f"; then say sqlite file "$(r stat -c %U -- "$f" | ${PLAIN})" file; ` +
            `elif r test -e "$f"; then say sqlite file root other; fi`,
        ]),
    ...(restore === undefined
      ? []
      : [
          ...dumpLines('rdump', `${BACKUPS}/${restore.slug}`),
          ...dumpLines('bdump', `${BACKUPS}/${restore.slug}/before-restore`),
          `if r test -f ${shellQuote(`${restore.app}/artisan`)}; then say artisan yes; else say artisan no; fi`,
        ]),
    'true',
  ].join('\n');
}

const isBackupFolder = (path: string): boolean =>
  path.startsWith(`${BACKUPS}/`) && BACKUP_SLUG_PATTERN.test(path.slice(BACKUPS.length + 1));
const isCheckedFolder = (path: string): boolean =>
  path === SCRIPTS || path === BACKUPS || isBackupFolder(path);
const KIB_OR_BYTES = /^\d{1,15}$/;

/** The checks script's output; a line that doesn't parse, or names another folder or engine, is left out. */
export function parseBackupChecks(output: string, marker: string): BackupChecks {
  let sqlite: BackupChecks['sqlite'];
  let restore: BackupChecks['restore'];
  const restoreOf = () => (restore ??= { dumps: [], beforeRestore: [], artisan: false });
  const engines = Object.fromEntries(
    BACKUP_SQL_ENGINES.map((engine) => [engine, { tool: false, auth: false, databases: new Set<string>() }]),
  ) as BackupChecks['engines'];
  const folders = new Map<string, FolderState>();
  let listed: BackupChecks['listed'] = null;
  let freeKb: number | null = null;
  const lastDumps = new Map<string, number>();
  for (const fields of framedLines(output, marker)) {
    const [key = '', first = '', second = '', third = ''] = fields;
    if (key === 'listed') {
      if (first === 'yes' || first === 'no' || first === 'cut') listed = first;
      continue;
    }
    if (key === 'disk') {
      if (fields.length === 2 && KIB_OR_BYTES.test(first)) freeKb = Number(first);
      continue;
    }
    if (key === 'dump') {
      if (fields.length === 3 && isBackupFolder(first) && KIB_OR_BYTES.test(second) && !lastDumps.has(first))
        lastDumps.set(first, Number(second));
      continue;
    }
    if (key === 'folder') {
      if (!isCheckedFolder(first) || folders.has(first)) continue;
      if (second === 'absent' || second === 'link' || second === 'other')
        folders.set(first, { kind: second });
      const stat = second === 'dir' ? /^(\d{1,10}) ([0-7]{1,4})$/.exec(third) : null;
      if (stat) folders.set(first, { kind: 'dir', uid: Number(stat[1]), mode: parseInt(stat[2] ?? '', 8) });
      continue;
    }
    if (key === 'sqlite') {
      sqlite ??= { tool: false, file: null };
      if (first === 'tool') sqlite.tool = second === 'yes';
      else if (first === 'file' && (third === 'file' || third === 'link' || third === 'other'))
        sqlite.file = { owner: /^[a-z_][a-z0-9_-]{0,31}$/.test(second) ? second : 'root', type: third };
      continue;
    }
    if (key === 'rdump' || key === 'bdump') {
      const list = key === 'rdump' ? restoreOf().dumps : restoreOf().beforeRestore;
      const dump = dumpOf(first, second, third);
      if (dump !== null && list.length < DUMPS_READ_MAX) list.push(dump);
      continue;
    }
    if (key === 'artisan') {
      restoreOf().artisan = first === 'yes';
      continue;
    }
    const engine = BACKUP_SQL_ENGINES.find((id) => id === first);
    if (engine === undefined) continue;
    const found = engines[engine];
    if (key === 'tool') found.tool = second === 'yes';
    else if (key === 'auth') found.auth = second === 'yes';
    else if (key === 'db' && BACKUP_DATABASE_PATTERN.test(second) && found.databases.size < DATABASES_MAX)
      found.databases.add(second);
  }
  return {
    engines,
    folders,
    listed,
    freeKb,
    lastDumps,
    ...(sqlite === undefined ? {} : { sqlite }),
    ...(restore === undefined ? {} : { restore }),
  };
}

// ── deploy.backups.download (WP 15.28) ───────────────────────────────────────────────────────────────────────────

/** The exit code of dumpReadScript when the dump isn't a plain file in its folder. */
export const DUMP_MISSING_EXIT = 3;
/** The dump read's first line, so tests can tell it apart. */
export const DUMP_READ_HEADER = '# backup dump (read-only)';

/** Root's read of one of a backup's dumps, as it is (gzip), to stdout; DUMP_MISSING_EXIT when it isn't there. */
export function dumpReadScript(
  root: RootPrivilege,
  slug: string,
  dump: string,
  beforeRestore: boolean,
): string {
  if (!BACKUP_SLUG_PATTERN.test(slug) || !BACKUP_DUMP_NAME_PATTERN.test(dump))
    throw new Error('A dump is read by its checked backup and name');
  const file = `${BACKUPS}/${slug}/${beforeRestore ? 'before-restore/' : ''}${dump}`;
  return [
    DUMP_READ_HEADER,
    rootFunction(root, 'closed'),
    `f=${shellQuote(file)}`,
    `if r test -L "$f" || ! r test -f "$f"; then exit ${DUMP_MISSING_EXIT}; fi`,
    'r cat -- "$f"',
  ].join('\n');
}

// ── deploy.backups.list ──────────────────────────────────────────────────────────────────────────────────────────

/** The listing script's first line, so tests can tell it apart. */
export const BACKUP_LIST_HEADER = '# backups (read-only)';

/**
 * Reads each backup timer (at most BACKUPS_MAX): its script's settings line, the heartbeat its service pings after it,
 * when systemd runs it next and how its last run ended, and, as root, its dumps' names, sizes and times. Changes
 * nothing.
 */
export function backupListScript(marker: string, root: RootPrivilege): string {
  return [
    BACKUP_LIST_HEADER,
    `K=${shellQuote(marker)}; X=${shellQuote(exe)}`,
    'PATH="$PATH:/usr/local/sbin:/usr/sbin:/sbin"',
    'shopt -s nullglob',
    SAY,
    asRoot(root),
    `line() { head -c 512 | head -n 1 | tr -d '\\000-\\037\\177'; }`,
    'n=0',
    'for t in /etc/systemd/system/"$X"-backup-*.timer; do',
    '  s=${t#/etc/systemd/system/"$X"-backup-}; s=${s%.timer}',
    '  case "$s" in \'\'|*[!a-z0-9-]*) continue ;; esac',
    `  n=$((n + 1)); [ "$n" -le ${BACKUPS_MAX} ] || break`,
    `  say backup "$s" "$(sed -n 's/^# settings: //p' "/usr/local/lib/$X/backup-$s.sh" 2>/dev/null | line)"`,
    `  say ping "$s" "$(sed -n 's/^OnSuccess=//p' "/etc/systemd/system/$X-backup-$s.service" 2>/dev/null | line)"`,
    '  say next "$s" "$(systemctl show --timestamp=unix -P NextElapseUSecRealtime -- "$X-backup-$s.timer" 2>/dev/null | line)"',
    '  say last "$s" "$(systemctl show --timestamp=unix -P ExecMainExitTimestamp -- "$X-backup-$s.service" 2>/dev/null | line)" ' +
      '"$(systemctl show -P Result -- "$X-backup-$s.service" 2>/dev/null | line)"',
    `  r find "/var/backups/$X/$s" -maxdepth 1 -type f ${DUMP_NAMES} -printf '%f\\037%s\\037%T@\\n' 2>/dev/null | ` +
      `head -n ${DUMPS_READ_MAX} | ${PLAIN} | while IFS= read -r d; do say dump "$s" "$d"; done`,
    `  r find "/var/backups/$X/$s/before-restore" -maxdepth 1 -type f ${DUMP_NAMES} -printf '%f\\037%s\\037%T@\\n' 2>/dev/null | ` +
      `head -n ${DUMPS_READ_MAX} | ${PLAIN} | while IFS= read -r d; do say bdump "$s" "$d"; done`,
    'done',
    'true',
  ].join('\n');
}

/** A backup script's settings line, after `# settings: `; a SQLite backup's ends with its file (WP 15.28). */
const SETTINGS = /^engine=(\S+) database=(\S+) keep=(\d{1,3}) schedule=(.+?)(?: path=(\/\S+))?$/;

/** The settings a backup's live script holds, from its `# settings:` line; null when it holds none that parse. */
export function settingsOf(
  text: string,
): { engine: BackupEngine; database: string; keep: number; schedule: string; path: string | null } | null {
  const line = text.split('\n').find((found) => found.startsWith('# settings: '));
  const [, engine, database = '', keep, schedule = '', path] =
    SETTINGS.exec(line?.slice('# settings: '.length) ?? '') ?? [];
  const known = BACKUP_ENGINES.find((id) => id === engine);
  if (known === undefined || !BACKUP_DATABASE_PATTERN.test(database)) return null;
  if ((known === 'sqlite') !== (path !== undefined)) return null;
  if (path !== undefined && !BackupSqlitePathSchema.safeParse(path).success) return null;
  return { engine: known, database, keep: Number(keep), schedule, path: path ?? null };
}

function dumpOf(name: string, bytes: string, mtime: string): ServerBackupDump | null {
  if (
    !BACKUP_DUMP_NAME_PATTERN.test(name) ||
    !/^\d{1,15}$/.test(bytes) ||
    !/^\d{1,12}(?:\.\d{1,10})?$/.test(mtime)
  )
    return null;
  return { name, bytes: Number(bytes), at: new Date(Math.round(Number(mtime) * 1000)).toISOString() };
}

/** The listing script's output: each backup whose settings parse, with its dumps newest first. */
export function parseBackupList(output: string, marker: string): ServerBackup[] {
  const found = new Map<
    string,
    {
      settings: string;
      next: string;
      last: [string, string];
      ping: string;
      dumps: ServerBackupDump[];
      before: ServerBackupDump[];
    }
  >();
  for (const [key = '', slug = '', first = '', second = '', third = ''] of framedLines(output, marker)) {
    if (!BACKUP_SLUG_PATTERN.test(slug)) continue;
    if (key === 'backup') {
      if (!found.has(slug) && found.size < BACKUPS_MAX)
        found.set(slug, { settings: first, next: '', last: ['', ''], ping: '', dumps: [], before: [] });
      continue;
    }
    const entry = found.get(slug);
    if (entry === undefined) continue;
    if (key === 'next') entry.next = first;
    else if (key === 'ping') entry.ping = first;
    else if (key === 'last') entry.last = [first, second];
    else if (
      (key === 'dump' || key === 'bdump') &&
      entry.dumps.length + entry.before.length < 2 * DUMPS_READ_MAX
    ) {
      const dump = dumpOf(first, second, third);
      if (dump !== null) (key === 'dump' ? entry.dumps : entry.before).push(dump);
    }
  }
  return [...found].flatMap(([slug, entry]) => {
    const [, engine, database, keep, schedule, path] = SETTINGS.exec(entry.settings) ?? [];
    const lastAt = unixTime(entry.last[0]);
    const newest = (dumps: ServerBackupDump[], max: number) =>
      dumps.sort((a, b) => b.at.localeCompare(a.at)).slice(0, max);
    const parsed = ServerBackupSchema.safeParse({
      slug,
      engine,
      database,
      schedule,
      keep: Number(keep),
      nextRunAt: unixTime(entry.next),
      lastRun: lastAt === null ? null : { at: lastAt, ok: entry.last[1] === 'success' },
      // The heartbeat its service pings after each run (deploy Phase 4 plan §3.5).
      heartbeat: pingedBy(entry.ping),
      dumps: newest(entry.dumps, BACKUP_KEEP_MAX),
      path: path ?? null,
      beforeRestore: newest(entry.before, BACKUP_BEFORE_RESTORE_MAX),
    });
    return parsed.success ? [parsed.data] : [];
  });
}

/** The Server's backups, read as root over `session`: TOOL_FAILED (never the server's stderr) when the read fails. */
export async function listBackups(
  session: SshSession,
  root: RootPrivilege,
  signal?: AbortSignal,
): Promise<ServerBackup[]> {
  const marker = newMarker();
  const output = await runRemote(session, backupListScript(marker, root), 'list the backups', {
    maxOutputBytes: 4 * 1024 * 1024,
    ...withSignal(signal),
  });
  return parseBackupList(output, marker);
}
