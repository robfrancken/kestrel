import { brand } from '@suite/brand';

import { RELEASE_AWK } from '#core/eol/read';
import { MASK_PROGRAM } from '#core/servers/logs/scripts';
import { assign, libraryScript } from '#core/servers/remote';
import { shellQuote } from '#core/util/shell-quote';
import { MONITOR_UNIT_PATTERN, type MonitorPrivilege } from '@suite/contracts';

import { INVENTORY_FILE_MAX_BYTES, LOCKFILES, REQUIREMENTS_FILE, REQUIREMENTS_MAX } from '../inventory/types';
import type { AccessRead, InventoryApp } from '../seams';
import type { CyclePlan } from './plan';
import type { PackageFamily } from './types';
import {
  checkArgv,
  DOCKER_ARGV,
  inodeArgv,
  isPlainAbsolute,
  isPlainPath,
  isRootRead,
  LIVEPATCH_ARGV,
  MONITOR_ROOT_LOGS,
  NEEDRESTART_ARGV,
  SUPERVISOR_ARGV,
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
/** The units read in detail (`systemctl show`) a cycle: the pins first, then the known and failed ones. */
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

const sudo = (privilege: MonitorPrivilege): string => `MON_SUDO=${privilege === 'sudo' ? 1 : 0}`;
const canRoot = (privilege: MonitorPrivilege): boolean => privilege === 'root' || privilege === 'sudo';

/** The access script: the login, its groups, the tools there, dnf's version and the kernel's hard link protection. */
export function accessScript(marker: string): string {
  return script(marker, [whole('MON_TIMEOUT', COMMAND_TIMEOUT_SECONDS)], 'mon_access');
}

/** The units the cycle and discovery list, and the known services they ask one by one without systemd's list. */
const units = (): string[] => [
  assign('MON_KNOWN', KNOWN_UNITS),
  list('MON_KNOWN_UNITS', KNOWN_SERVICE_NAMES),
];

/** The cycle (§4.4): health, services, the journal, file chunks and Docker's logs, in one read. */
export function cycleScript(
  marker: string,
  input: {
    plan: CyclePlan;
    access: Pick<AccessRead, 'privilege' | 'tools'>;
    budgetBytes: number;
    pinned?: readonly string[];
  },
): string {
  const { plan, access, budgetBytes, pinned = [] } = input;
  const root = canRoot(access.privilege);
  const rootPaths = [
    ...new Set(plan.files.filter((file) => file.root).flatMap((file) => [file.path, `${file.path}.1`])),
  ];
  const allowed = new Set(rootPaths);
  const rootArgv = (argv: string[], paths: ReadonlySet<string> = new Set()): string[] => {
    if (!root) return [];
    if (!isRootRead(argv, paths)) throw new Error('Root reads only in the shapes remote/values.ts allows');
    return argv;
  };
  const files = plan.files.filter((file) => !file.root || root);
  const docker = root ? plan.docker : [];
  return script(
    marker,
    [
      whole('MON_TIMEOUT', COMMAND_TIMEOUT_SECONDS),
      sudo(access.privilege),
      assign('MON_MASK_PROGRAM', MASK_PROGRAM),
      ...units(),
      // The user's pins, checked again where they meet bash (the API checked them on the way in).
      list('MON_PINNED', pinned.filter((unit) => MONITOR_UNIT_PATTERN.test(unit)).slice(0, WATCHED_MAX)),
      list('MON_SUPERVISOR', access.tools.supervisorctl ? rootArgv(SUPERVISOR_ARGV) : []),
      list('MON_DOCKER', access.tools.docker ? rootArgv(DOCKER_ARGV) : []),
      list('MON_JOURNAL', access.tools.journalctl ? plan.journal.units : []),
      assign('MON_JCURSOR', plan.journal.cursor ?? ''),
      `MON_KERNEL=${plan.kernel && access.tools.journalctl ? 1 : 0}`,
      assign('MON_KCURSOR', plan.kernel?.cursor ?? ''),
      whole('MON_BUDGET', budgetBytes),
      whole('MON_BEHIND', SOURCE_MAX_BYTES),
      whole('MON_JUMP', JUMP_BYTES),
      whole('MON_CUT', LINE_CUT_BYTES),
      list('MON_CHECK', rootPaths.length > 0 ? rootArgv(checkArgv(rootPaths), allowed) : []),
      list('MON_INODES', rootPaths.length > 0 ? rootArgv(inodeArgv(rootPaths), allowed) : []),
      list(
        'MON_F_ID',
        files.map((file) => file.id),
      ),
      list(
        'MON_F_PATH',
        files.map((file) => file.path),
      ),
      list(
        'MON_F_ROOT',
        files.map((file) => (file.root ? 1 : 0)),
      ),
      list(
        'MON_F_NEW',
        files.map((file) => (file.fresh ? 1 : 0)),
      ),
      list(
        'MON_F_OFF',
        files.map((file) => file.offset),
      ),
      list(
        'MON_F_INO',
        files.map((file) => file.inode),
      ),
      list(
        'MON_F_MAX',
        files.map(() => Math.min(SOURCE_MAX_BYTES, budgetBytes)),
      ),
      list(
        'MON_F_ENV',
        files.map((file) => file.envFile ?? ''),
      ),
      list(
        'MON_D_ID',
        docker.map((source) => source.id),
      ),
      list(
        'MON_D_NAME',
        docker.map((source) => source.container),
      ),
      list(
        'MON_D_SINCE',
        docker.map((source) => source.since ?? 0),
      ),
    ],
    'mon_cycle',
  );
}

/**
 * Updates and the kernel (§4.4), with apt or dnf. Root runs needrestart and Livepatch when it can; needrestart only
 * when the access read found it safe to run (`needrestart`: 3.8 or the distro's patched build, remote/needrestart.ts).
 */
export function updatesScript(
  marker: string,
  family: PackageFamily,
  privilege: MonitorPrivilege,
  needrestart: boolean,
): string {
  const root = canRoot(privilege);
  for (const argv of [NEEDRESTART_ARGV, LIVEPATCH_ARGV])
    if (!isRootRead(argv, new Set()))
      throw new Error('Root reads only in the shapes remote/values.ts allows');
  return script(
    marker,
    [
      whole('MON_TIMEOUT', family === 'apt' ? SIMULATION_TIMEOUT_SECONDS : COMMAND_TIMEOUT_SECONDS * 3),
      sudo(privilege),
      assign('MON_FAMILY', family),
      whole('MON_NR', needrestart ? 1 : 0),
      list('MON_NEEDRESTART', root && needrestart ? NEEDRESTART_ARGV : []),
      list('MON_LIVEPATCH', root ? LIVEPATCH_ARGV : []),
    ],
    'mon_updates',
  );
}

/** Discovery (§4.4): os-release, the units, nginx's sites, PHP-FPM, the databases', Redis's, auth's and Supervisor's logs, apps. */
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
      ...units(),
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

/**
 * The shared safe-read check (servers/logs) of discovery's root sources, and Docker's containers: whether root can
 * read them, the script finds itself (`sudo -n true`, which never prompts).
 */
export function checkScript(marker: string, paths: readonly string[]): string {
  const rooted = paths.filter((path) => MONITOR_ROOT_LOGS.test(path));
  const argv = checkArgv(rooted);
  if (rooted.length > 0 && !isRootRead(argv, new Set(rooted)))
    throw new Error('Root reads only in the shapes remote/values.ts allows');
  return script(
    marker,
    [
      whole('MON_TIMEOUT', COMMAND_TIMEOUT_SECONDS),
      'MON_SUDO=0',
      list('MON_CHECK', rooted.length > 0 ? argv : []),
      list('MON_DOCKER', DOCKER_ARGV),
    ],
    'mon_check',
  );
}

/** The inventory's own deadline per command: rpm's database is slow on a small Server. */
export const INVENTORY_TIMEOUT_SECONDS = 30;

/** The plain apps: a plain deploy path, and a live release under it or the usual roots. */
export function inventoryApps(apps: readonly InventoryApp[]): InventoryApp[] {
  const usable = apps.filter((app) => isPlainAbsolute(app.appPath));
  const appPaths = usable.map((app) => app.appPath);
  return usable.filter((app) => app.livePath === app.appPath || isPlainPath(app.livePath, appPaths));
}

/**
 * The inventory's list (§4.6 step 1): the OS's packages with dpkg or rpm (none for a system OSV can't be asked
 * about), and which of the fixed lockfiles each plain app's live release holds. `apps` must be inventoryApps'.
 */
export function inventoryScript(
  marker: string,
  input: { packages: 'dpkg' | 'rpm' | null; apps: readonly InventoryApp[] },
): string {
  const apps = inventoryApps(input.apps);
  return script(
    marker,
    [
      whole('MON_TIMEOUT', INVENTORY_TIMEOUT_SECONDS),
      assign('MON_PKG', input.packages ?? ''),
      // Where each installed package came from: only the official archives' go to OSV (inventory/os.ts).
      assign('MON_REL_AWK', RELEASE_AWK),
      list(
        'MON_APP_PATH',
        apps.map((app) => app.appPath),
      ),
      list(
        'MON_INV_DIR',
        apps.map((app) => app.livePath),
      ),
      list(
        'MON_LOCKFILES',
        LOCKFILES.map((lockfile) => lockfile.file),
      ),
      whole('MON_REQ_MAX', REQUIREMENTS_MAX),
    ],
    'mon_inventory',
  );
}

/**
 * One lockfile of a live release, read whole up to the cap. `file` is one of LOCKFILES or a requirements file's name
 * the list sent, checked again here.
 */
export function lockfileScript(marker: string, app: InventoryApp, file: string): string {
  const [plain] = inventoryApps([app]);
  if (!plain || !(LOCKFILES.some((lockfile) => lockfile.file === file) || REQUIREMENTS_FILE.test(file)))
    throw new Error('A lockfile is one of the fixed names, in a plain live release');
  const path = `${plain.livePath}/${file}`;
  if (!isPlainPath(path, [plain.appPath]))
    throw new Error('A lockfile is one of the fixed names, in a plain live release');
  return script(
    marker,
    [
      whole('MON_TIMEOUT', COMMAND_TIMEOUT_SECONDS),
      list('MON_APP_PATH', [plain.appPath]),
      assign('MON_FILE', path),
      whole('MON_MAX', INVENTORY_FILE_MAX_BYTES),
    ],
    'mon_lockfile',
  );
}
