import { brand } from '@suite/brand';

import { RELEASE_AWK } from '#core/eol/read';
import { checkMarker } from '#core/servers/frame';
import { MASK_PROGRAM, SAFE_READ_CHECK } from '#core/servers/logs/scripts';
import { MONITOR_READ, MONITOR_READ_IDS_MAX } from '#core/servers/monitor-read';
import { MONITOR_WATCH, MONITOR_WATCH_FILES } from '#core/servers/monitor-watch';
import type { RootReads } from '#core/servers/root-reads';
import { assign, libraryScript } from '#core/servers/remote';
import { shellQuote } from '#core/util/shell-quote';
import {
  MONITOR_ACCESS_SOURCE_ID,
  MONITOR_SITE_NAME_PATTERN,
  MONITOR_UNIT_PATTERN,
  MONITOR_WATCHER_SITES_MAX,
  MonitorSitePathSchema,
} from '@suite/contracts';

import { INVENTORY_FILE_MAX_BYTES, LOCKFILES, REQUIREMENTS_FILE, REQUIREMENTS_MAX } from '../inventory/types';
import type { AccessRead, InventoryApp, SiteCheck } from '../seams';
import type { CyclePlan } from './plan';
import type { PackageFamily, ReadHelper } from './types';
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
  rootReads,
  SUPERVISOR_ARGV,
} from './values';

// The read scripts' named builders (monitor applet design §4.4, MON-17): monitor.sh, the static library, after
// shellQuote'd MON_* assignments and before the one function each read calls. Every value is checked here, where it
// meets bash: a marker of 32 hex characters, whole numbers, units, cursors, containers and paths against their
// patterns (values.ts), and each argv root runs against the applet's shapes. A source that fails is left out; the
// parse reports it.

/** The scripts' first line, so tests can tell them apart. */
export const MONITOR_HEADER = '# monitor reads (read-only)';

const LIBRARY = [loadText(), SAFE_READ_CHECK].join('\n');

function loadText(): string {
  // Bundled as text through Vite's `?raw`, like the shared log reads' logs.sh.
  const files = import.meta.glob<string>('./monitor.sh', { eager: true, query: '?raw', import: 'default' });
  const text = files['./monitor.sh'];
  if (text === undefined) throw new Error('./monitor.sh is missing from the bundle');
  return text;
}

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
  checkMarker(marker, 'A monitor script’s marker');
  return libraryScript(MONITOR_HEADER, [assign('MON_MARKER', marker), ...assignments], LIBRARY, call);
}

/** How root's reads run (values.ts rootReads): sudo for a login with its own, else the read helper by subcommand. */
const rootAssignments = (mode: RootReads | null): string[] => [
  `MON_SUDO=${mode === 'sudo' ? 1 : 0}`,
  assign('MON_HELPER', mode === 'helper' ? MONITOR_READ.helper : ''),
];

/** Where mon_access looks for the monitor login's read helper, and its sources file (servers/monitor-read.ts). */
const helperAt = (): string[] => [
  assign('MON_HELPER_AT', MONITOR_READ.helper),
  assign('MON_HELPER_SOURCES', MONITOR_READ.sources),
];

/**
 * The access script: the login, its groups, the tools there, dnf's version, the kernel's hard link protection, and
 * the read helper when sudo lets the login run it, with the logs it lists.
 */
export function accessScript(marker: string): string {
  return script(marker, [whole('MON_TIMEOUT', COMMAND_TIMEOUT_SECONDS), ...helperAt()], 'mon_access');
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
    access: Pick<AccessRead, 'privilege' | 'tools' | 'helper'>;
    budgetBytes: number;
    pinned?: readonly string[];
    sites?: readonly SiteCheck[];
  },
): string {
  const { plan, access, budgetBytes, pinned = [] } = input;
  // Checked again where they meet bash: names as nginx's scan takes them, plain paths, whole ports.
  const sites = (input.sites ?? [])
    .filter(
      (site) =>
        MONITOR_SITE_NAME_PATTERN.test(site.name) &&
        MonitorSitePathSchema.safeParse(site.path).success &&
        Number.isInteger(site.port) &&
        site.port >= 1 &&
        site.port <= 65_535,
    )
    .slice(0, MONITOR_WATCHER_SITES_MAX);
  const mode = rootReads(access);
  const root = mode !== null;
  const helper = mode === 'helper';
  // Through the read helper, a root file is read only by an id its sources file lists; it finds the path itself.
  const listed = new Set(access.helper?.sources.map((source) => source.id) ?? []);
  const files = plan.files.filter((file) => !file.root || (root && (!helper || listed.has(file.id))));
  const rootIds = files.filter((file) => file.root).map((file) => file.id);
  const rootPaths = helper
    ? []
    : [...new Set(files.filter((file) => file.root).flatMap((file) => [file.path, `${file.path}.1`]))];
  const allowed = new Set(rootPaths);
  const rootArgv = (argv: string[], paths: ReadonlySet<string> = new Set()): string[] => {
    if (!root) return [];
    if (!isRootRead(argv, paths)) throw new Error('Root reads only in the shapes remote/values.ts allows');
    return argv;
  };
  const docker = root ? plan.docker : [];
  return script(
    marker,
    [
      whole('MON_TIMEOUT', COMMAND_TIMEOUT_SECONDS),
      ...rootAssignments(mode),
      assign('MON_MASK_PROGRAM', MASK_PROGRAM),
      ...units(),
      // The user's pins, checked again where they meet bash (the API checked them on the way in).
      list('MON_PINNED', pinned.filter((unit) => MONITOR_UNIT_PATTERN.test(unit)).slice(0, WATCHED_MAX)),
      list(
        'MON_SUPERVISOR',
        !access.tools.supervisorctl ? [] : helper ? ['supervisor'] : rootArgv(SUPERVISOR_ARGV),
      ),
      list('MON_DOCKER', !access.tools.docker ? [] : helper ? ['docker-ps'] : rootArgv(DOCKER_ARGV)),
      list('MON_JOURNAL', access.tools.journalctl ? plan.journal.units : []),
      assign('MON_JCURSOR', plan.journal.cursor ?? ''),
      `MON_KERNEL=${plan.kernel && access.tools.journalctl ? 1 : 0}`,
      assign('MON_KCURSOR', plan.kernel?.cursor ?? ''),
      whole('MON_BUDGET', budgetBytes),
      list(
        'MON_SITE_NAME',
        sites.map((site) => site.name),
      ),
      list(
        'MON_SITE_PATH',
        sites.map((site) => site.path),
      ),
      list(
        'MON_SITE_TLS',
        sites.map((site) => (site.tls ? 1 : 0)),
      ),
      list(
        'MON_SITE_PORT',
        sites.map((site) => site.port),
      ),
      whole('MON_BEHIND', SOURCE_MAX_BYTES),
      whole('MON_JUMP', JUMP_BYTES),
      whole('MON_CUT', LINE_CUT_BYTES),
      list(
        'MON_CHECK',
        helper ? helperStat(rootIds) : rootPaths.length > 0 ? rootArgv(checkArgv(rootPaths), allowed) : [],
      ),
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
 * Updates and the kernel (§4.4), with apt or dnf. Root runs needrestart and Livepatch when it can: `mode` is
 * values.ts's rootReads. needrestart runs only when the access read found it safe to run (`needrestart`: 3.8 or the
 * distro's patched build, remote/needrestart.ts).
 */
export function updatesScript(
  marker: string,
  family: PackageFamily,
  mode: RootReads | null,
  needrestart: boolean,
): string {
  for (const argv of [NEEDRESTART_ARGV, LIVEPATCH_ARGV])
    if (!isRootRead(argv, new Set()))
      throw new Error('Root reads only in the shapes remote/values.ts allows');
  const read = (argv: string[], subcommand: string): string[] =>
    mode === null ? [] : mode === 'helper' ? [subcommand] : argv;
  return script(
    marker,
    [
      whole('MON_TIMEOUT', family === 'apt' ? SIMULATION_TIMEOUT_SECONDS : COMMAND_TIMEOUT_SECONDS * 3),
      ...rootAssignments(mode),
      assign('MON_FAMILY', family),
      whole('MON_NR', needrestart ? 1 : 0),
      list('MON_NEEDRESTART', needrestart ? read(NEEDRESTART_ARGV, 'needrestart') : []),
      list('MON_LIVEPATCH', read(LIVEPATCH_ARGV, 'livepatch')),
    ],
    'mon_updates',
  );
}

/** Discovery (§4.4): the units, nginx's sites, PHP-FPM, the databases', Redis's, auth's and Supervisor's logs, apps. */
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
      ...helperAt(),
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
 * read them, the script finds itself (`sudo -n true`, which never prompts). Without sudo, a login the read helper
 * serves has the helper run the same check on the sources its file lists (`helper`, from the scan): its `stat` of
 * their ids, MON_HCHECK.
 */
export function checkScript(
  marker: string,
  paths: readonly string[],
  helper: ReadHelper | null = null,
): string {
  const rooted = paths.filter((path) => MONITOR_ROOT_LOGS.test(path));
  const argv = checkArgv(rooted);
  if (rooted.length > 0 && !isRootRead(argv, new Set(rooted)))
    throw new Error('Root reads only in the shapes remote/values.ts allows');
  const ids = (helper?.sources ?? [])
    .filter((source) => rooted.includes(source.path))
    .map((source) => source.id);
  return script(
    marker,
    [
      whole('MON_TIMEOUT', COMMAND_TIMEOUT_SECONDS),
      'MON_SUDO=0',
      assign('MON_HELPER', helper === null ? '' : MONITOR_READ.helper),
      list('MON_CHECK', rooted.length > 0 ? argv : []),
      list('MON_HCHECK', helperStat(ids)),
      list('MON_DOCKER', DOCKER_ARGV),
    ],
    'mon_check',
  );
}

/** The read helper's `stat` of sources by id (at most MONITOR_READ_IDS_MAX, each the contract's pattern), or nothing. */
function helperStat(ids: readonly string[]): string[] {
  const usable = ids.filter((id) => MONITOR_ACCESS_SOURCE_ID.test(id)).slice(0, MONITOR_READ_IDS_MAX);
  return usable.length === 0 ? [] : ['stat', ...usable];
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

/** The monitor watcher (§4.10, WP 16.20): its files, config and state, and the samples it kept after `since`. */
export function watcherScript(marker: string, since: number): string {
  return script(
    marker,
    [
      whole('MON_TIMEOUT', COMMAND_TIMEOUT_SECONDS),
      assign('MON_W_USER', MONITOR_READ.user),
      list('MON_W_FILES', MONITOR_WATCH_FILES),
      assign('MON_W_CONF', MONITOR_WATCH.conf),
      assign('MON_W_STATE', MONITOR_WATCH.stateDir),
      assign('MON_W_SENDMAIL', MONITOR_WATCH.sendmail),
      assign('MON_W_POSTDROP', MONITOR_WATCH.postdrop),
      whole('MON_W_SINCE', since),
    ],
    'mon_watcher',
  );
}
