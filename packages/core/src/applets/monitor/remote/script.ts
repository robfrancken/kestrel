import { brand } from '@suite/brand';

import { MASK_PROGRAM } from '#core/servers/logs/scripts';
import { assign, libraryScript } from '#core/servers/remote';
import { shellQuote } from '#core/util/shell-quote';
import type { AccessRead, CycleInput, PackageFamily, SourceCursor } from './types';
import {
  checkArgv,
  CONTAINER_PATTERN,
  CURSOR_PATTERN,
  DOCKER_ARGV,
  inodeArgv,
  isPlainAbsolute,
  isPlainPath,
  isRootRead,
  LIVEPATCH_ARGV,
  MONITOR_ROOT_LOGS,
  NEEDRESTART_ARGV,
  SOURCE_ID_PATTERN,
  SUPERVISOR_ARGV,
  UNIT_PATTERN,
} from './values';

// The read scripts' named builders (monitor applet design §4.4, MON-17): monitor.sh, the static library, after
// shellQuote'd MON_* assignments and before the one function each read calls. Every value is checked here, where it
// meets bash: a marker of 32 hex characters, whole numbers, units, cursors, containers and paths against their
// patterns (values.ts), and each argv root runs against the applet's shapes. A source that fails is left out; the
// parse reports it.

/** The scripts' first line, so tests can tell them apart. */
export const MONITOR_HEADER = '# monitor reads (read-only)';

const LIBRARY = loadText();

function loadText(): string {
  // Bundled as text through Vite's `?raw`, like the shared log reads' logs.sh.
  const files = import.meta.glob<string>('./monitor.sh', { eager: true, query: '?raw', import: 'default' });
  const text = files['./monitor.sh'];
  if (text === undefined) throw new Error('./monitor.sh is missing from the bundle');
  return text;
}

const MARKER = /^[0-9a-f]{32}$/;
/** How long one command may run on the Server; the apt simulation, the heaviest, gets longer. */
export const COMMAND_TIMEOUT_SECONDS = 10;
export const SIMULATION_TIMEOUT_SECONDS = 60;
/** A source read at most this much a cycle; one further behind jumps to its last JUMP bytes (MON-8). */
export const SOURCE_MAX_BYTES = 1024 * 1024;
export const JUMP_BYTES = 256 * 1024;
/** A line with no newline over this is cut and consumed. */
export const LINE_CUT_BYTES = 64 * 1024;
const WATCHED_MAX = 64;

const exe = brand.executableName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** The units watched whether or not they failed (§4.4 "Watched units"), as a bash ERE. */
export const KNOWN_UNITS =
  `^(nginx|apache2|httpd|php([0-9]{1,2}\\.[0-9]{1,2})?-fpm|mysql|mysqld|mariadb|postgresql(@[A-Za-z0-9._-]+)?|` +
  `redis(-server)?|memcached|supervisor|supervisord|cron|crond|ssh|sshd|fail2ban|ufw|firewalld|docker|containerd|` +
  `unattended-upgrades|${exe}-[A-Za-z0-9@:._-]+)\\.service$|` +
  `^(certbot|apt-daily|apt-daily-upgrade|dnf-makecache|dnf-automatic|dnf-automatic-install|` +
  `${exe}-[A-Za-z0-9@:._-]+)\\.timer$`;
/** Where systemd has no list (a container's shim), the known services asked one by one. */
const KNOWN_SERVICE_NAMES = [
  'nginx',
  'apache2',
  'httpd',
  'php-fpm',
  'mysql',
  'mysqld',
  'mariadb',
  'postgresql',
  'redis-server',
  'redis',
  'memcached',
  'supervisor',
  'cron',
  'crond',
  'ssh',
  'sshd',
  'fail2ban',
  'docker',
];

const list = (name: string, values: readonly (string | number)[]): string =>
  `${name}=(${values.map((value) => shellQuote(String(value))).join(' ')})`;

function whole(name: string, value: number): string {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`${name} must be a whole number`);
  return `${name}=${value}`;
}

function script(marker: string, assignments: string[], call: string): string {
  if (!MARKER.test(marker)) throw new Error('A monitor script’s marker is 32 hex characters');
  return libraryScript(MONITOR_HEADER, [assign('MON_MARKER', marker), ...assignments], LIBRARY, call);
}

/** Root's argv, after the applet's shapes allow it; an empty list when the login has no passwordless root. */
function rootArgv(access: AccessRead, argv: string[], paths: ReadonlySet<string> = new Set()): string[] {
  if (access.privilege !== 'root' && access.privilege !== 'sudo') return [];
  if (!isRootRead(argv, paths)) throw new Error('Root reads only in the shapes remote/values.ts allows');
  return argv;
}

const sudo = (access: AccessRead): string => `MON_SUDO=${access.privilege === 'sudo' ? 1 : 0}`;

/** The access script: the login, its groups, the tools there, dnf's version and the kernel's hard link protection. */
export function accessScript(marker: string): string {
  return script(marker, [whole('MON_TIMEOUT', COMMAND_TIMEOUT_SECONDS)], 'mon_access');
}

type FileCursor = Extract<SourceCursor, { origin: 'file' }>;
type JournalCursor = Extract<SourceCursor, { origin: 'journal' }>;
type DockerCursor = Extract<SourceCursor, { origin: 'docker' }>;

/** Whether a file source may go into the script: its id, path and `.env` plain, and root's only in root's folders. */
export function isUsableFile(source: FileCursor, appPaths: readonly string[]): boolean {
  return (
    SOURCE_ID_PATTERN.test(source.id) &&
    isPlainPath(source.path, appPaths) &&
    (source.envFile === null || isPlainPath(source.envFile, appPaths)) &&
    (!source.root || MONITOR_ROOT_LOGS.test(source.path)) &&
    Number.isSafeInteger(source.offset) &&
    source.offset >= 0 &&
    (source.inode === null || /^\d{1,20}$/.test(source.inode))
  );
}

/** A journal cursor's unit set, when every unit in it is one. */
const unitSet = (units: string): string =>
  units.split(' ').every((unit) => UNIT_PATTERN.test(unit)) ? units : '';

/** The cycle (§4.4): health, services, the journal, file chunks and Docker's logs, in one read. */
export function cycleScript(marker: string, input: Omit<CycleInput, 'session'>): string {
  const { access, sources, budgetBytes, pinned = [], appPaths = [] } = input;
  const files = sources.filter(
    (source): source is FileCursor => source.origin === 'file' && isUsableFile(source, appPaths),
  );
  const rooted = files.filter((source) => source.root);
  const rootPaths = [...new Set(rooted.flatMap((source) => [source.path, `${source.path}.1`]))];
  const allowed = new Set(rootPaths);
  const units = sources.find(
    (source): source is JournalCursor => source.origin === 'journal' && !source.kernel,
  );
  const kernel = sources.find(
    (source): source is JournalCursor => source.origin === 'journal' && source.kernel,
  );
  const containers = sources.filter(
    (source): source is DockerCursor =>
      source.origin === 'docker' &&
      SOURCE_ID_PATTERN.test(source.id) &&
      CONTAINER_PATTERN.test(source.container) &&
      Number.isSafeInteger(source.since) &&
      source.since >= 0,
  );
  const canRoot = access.privilege === 'root' || access.privilege === 'sudo';
  return script(
    marker,
    [
      whole('MON_TIMEOUT', COMMAND_TIMEOUT_SECONDS),
      sudo(access),
      assign('MON_MASK_PROGRAM', MASK_PROGRAM),
      assign('MON_KNOWN', KNOWN_UNITS),
      list('MON_KNOWN_UNITS', KNOWN_SERVICE_NAMES),
      list('MON_PINNED', pinned.filter((unit) => UNIT_PATTERN.test(unit)).slice(0, WATCHED_MAX)),
      list('MON_SUPERVISOR', access.tools.supervisorctl ? rootArgv(access, SUPERVISOR_ARGV) : []),
      list('MON_DOCKER', access.tools.docker ? rootArgv(access, DOCKER_ARGV) : []),
      assign('MON_JCURSOR', units?.cursor && CURSOR_PATTERN.test(units.cursor) ? units.cursor : ''),
      assign('MON_JUNITS', units ? unitSet(units.units) : ''),
      assign('MON_KCURSOR', kernel?.cursor && CURSOR_PATTERN.test(kernel.cursor) ? kernel.cursor : ''),
      whole('MON_BUDGET', budgetBytes),
      whole('MON_BEHIND', SOURCE_MAX_BYTES),
      whole('MON_JUMP', JUMP_BYTES),
      whole('MON_CUT', LINE_CUT_BYTES),
      list(
        'MON_CHECK',
        canRoot && rootPaths.length > 0 ? rootArgv(access, checkArgv(rootPaths), allowed) : [],
      ),
      list(
        'MON_INODES',
        canRoot && rootPaths.length > 0 ? rootArgv(access, inodeArgv(rootPaths), allowed) : [],
      ),
      list('MON_APP_PATH', appPaths.filter(isPlainAbsolute)),
      list(
        'MON_F_ID',
        files.map((source) => source.id),
      ),
      list(
        'MON_F_PATH',
        files.map((source) => source.path),
      ),
      list(
        'MON_F_ROOT',
        files.map((source) => (source.root ? 1 : 0)),
      ),
      list(
        'MON_F_SAFE',
        files.map((source) => (source.root && source.safe && canRoot ? 1 : 0)),
      ),
      list(
        'MON_F_OFF',
        files.map((source) => source.offset),
      ),
      list(
        'MON_F_INO',
        files.map((source) => source.inode ?? ''),
      ),
      list(
        'MON_F_MAX',
        files.map(() => Math.min(SOURCE_MAX_BYTES, budgetBytes)),
      ),
      list(
        'MON_F_ENV',
        files.map((source) => source.envFile ?? ''),
      ),
      list('MON_D_ID', canRoot ? containers.map((source) => source.id) : []),
      list('MON_D_NAME', canRoot ? containers.map((source) => source.container) : []),
      list('MON_D_SINCE', canRoot ? containers.map((source) => source.since) : []),
    ],
    'mon_cycle',
  );
}

/** Updates and the kernel (§4.4), with apt or dnf. Root runs needrestart and Livepatch when it can. */
export function updatesScript(marker: string, family: PackageFamily, access: AccessRead): string {
  return script(
    marker,
    [
      whole('MON_TIMEOUT', family === 'apt' ? SIMULATION_TIMEOUT_SECONDS : COMMAND_TIMEOUT_SECONDS * 3),
      sudo(access),
      assign('MON_FAMILY', family),
      `MON_DNF5=${access.dnf5 ? 1 : 0}`,
      list('MON_NEEDRESTART', access.tools.needrestart ? rootArgv(access, NEEDRESTART_ARGV) : []),
      list('MON_LIVEPATCH', access.tools.livepatch ? rootArgv(access, LIVEPATCH_ARGV) : []),
    ],
    'mon_updates',
  );
}

/** Discovery (§4.4): os-release, nginx's sites, PHP-FPM, the databases', Redis's and auth's logs, Supervisor's, apps. */
export function discoverScript(
  marker: string,
  apps: readonly { path: string; livePath: string; envFile: string | null }[],
): string {
  const usable = apps.filter((app) => isPlainAbsolute(app.path));
  const appPaths = usable.map((app) => app.path);
  const plain = usable.filter(
    (app) =>
      isPlainPath(app.livePath, appPaths) && (app.envFile === null || isPlainPath(app.envFile, appPaths)),
  );
  return script(
    marker,
    [
      whole('MON_TIMEOUT', COMMAND_TIMEOUT_SECONDS),
      list(
        'MON_APP_PATH',
        plain.map((app) => app.path),
      ),
      list(
        'MON_APP_LIVE',
        plain.map((app) => app.livePath),
      ),
      list(
        'MON_APP_ENV',
        plain.map((app) => app.envFile ?? ''),
      ),
    ],
    'mon_discover',
  );
}
