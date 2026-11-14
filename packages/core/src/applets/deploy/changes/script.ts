import { brand, withBrand } from '@suite/brand';
import {
  APT_PACKAGE_PATTERN,
  BACKUP_SLUG_PATTERN,
  DEPLOY_ID_PATTERN,
  DEPLOY_PROCESS_NAME_PATTERN,
  isCidr,
  MONITOR_PINNED_VERSION_PATTERN,
  ProvisionDeployUserSchema,
  ProvisionSwapMiBSchema,
  ProvisionTimezoneSchema,
  RESTART_UNIT_PATTERN,
  SERVER_ARGV_MAX,
  SERVER_OPERATIONS_MAX,
  ServerOperationSchema,
  type ServerJobStepId,
  type ServerOperation,
} from '@suite/contracts';

import { CHECK_UPDATE_AWK, NEVRA_PATTERN } from '#core/servers/dnf';
import { checkMarker } from '#core/servers/frame';
import { MONITOR_WATCH } from '#core/servers/monitor-watch';
import { MONITOR_READ } from '#core/servers/root-reads';
import { shellQuote } from '#core/util/shell-quote';
import type { RootPrivilege } from '../jobs/privilege';
import { checkRunDir } from '../jobs/protocol';
import type { DetachedFiles } from '../runner/detached';
import { isManagedPath, managedArea, managedMode, UNIX_NAME } from './templates';

// The change-set job's script builder (deploy Phase 2 plan §3.1, §2 choice 4): one pure function from an approved
// change set to the bash text that runs on the Server, the named builder `suite/no-shell-string` asks for. Every value
// goes into a JOB_* assignment as one shellQuote'd word (arrays with their operation's index), and the body after
// apply.sh, the static library, is one line per step and per operation, in the change set's order: what runs as root is
// exactly what the change set shows, plus the library's fixed file handling. The operations are checked again here,
// where they meet bash, though the engine built them.
//
// The order is the change set's: packages, then commands that come before the files (certbot issuing a certificate the
// new site file names), the files and the site's link, the validators, the reloads, then commands that come after them
// (certbot deleting a certificate no file names any more). A change set has commands on one side of the files only, and
// one that reloads files it wrote must validate them first.
//
// A firewall change set (§3.5) is ufw argv only, and never runs without its guard: the job checks ufw's rule files
// against their hashes as planned, arms the timed revert, runs the argv (each refused while the revert isn't armed),
// then waits in `guard` until a new connection from the core confirms the change or the revert puts the rules back.

const LIBRARY = loadText();

function loadText(): string {
  // Bundled as text through Vite's `?raw`, like the deploy runner's stage.sh.
  const files = import.meta.glob<string>('./apply.sh', { eager: true, query: '?raw', import: 'default' });
  const text = files['./apply.sh'];
  if (text === undefined) throw new Error('./apply.sh is missing from the bundle');
  return text;
}

/** The server lock (§2 choice 5, Q14), in a folder /run empties at boot. */
export const SERVER_LOCK_DIR = `/run/lock/${brand.executableName}-server`;
/** The job's own watchdog (`apt-get` can be slow); the core follows it for a little longer. */
export const JOB_TIMEOUT_SECONDS = 30 * 60;

const PLAIN_PATH = /^(?:\/[A-Za-z0-9._-]+)+$/;
/**
 * The programs a change set may run with any arguments (review of #284): the tools the areas drive, by name on root's
 * PATH. Never a shell or `env`; apt and dpkg run only from the packages operation and an upgrade, as apply.sh shapes
 * them; `ln` only as a site's link, and the programs in SHAPES only in their exact argv.
 */
const PROGRAMS: ReadonlySet<string> = new Set([
  'nginx',
  'supervisorctl',
  'certbot',
  'ufw',
  'update-alternatives',
]);
const PHP_FPM = /^php-fpm(?:\d{1,2}\.\d{1,2})?$/;

const exe = brand.executableName;
const SWAP_FILE = `/var/lib/${exe}/swapfile`;
/** Where provisioning downloads Composer's installer: a folder of root's, 0700, never a home or a job's run folder. */
export const COMPOSER_STAGING = `/var/lib/${exe}/provision`;
export const COMPOSER_SETUP = `${COMPOSER_STAGING}/composer-setup.php`;
export const COMPOSER_SIG = `${COMPOSER_STAGING}/installer.sig`;
/**
 * Composer's own check of its installer (deploy Phase 3 plan §1.2 item 9): the installer's SHA-384 must equal the
 * signature composer.github.io publishes, or `php -r` exits 1 and nothing runs it. `$argv[0]` is `-` under `-r`.
 */
export const COMPOSER_VERIFY =
  'exit(hash_file("sha384", $argv[1]) === trim((string) file_get_contents($argv[2])) ? 0 : 1);';
/** Each download and the only URL it comes from. */
const DOWNLOADS: ReadonlyMap<string, string> = new Map([
  [COMPOSER_SETUP, 'https://getcomposer.org/installer'],
  [COMPOSER_SIG, 'https://composer.github.io/installer.sig'],
]);
const CURL = ['-fsSL', '--proto', '=https', '--tlsv1.2', '--max-time', '120', '-o'];

const same = (args: readonly string[], expected: readonly string[]): boolean =>
  args.length === expected.length && args.every((arg, index) => arg === expected[index]);
const swapSize = (arg: string | undefined): boolean => {
  const mib = /^([1-9]\d{2,4})MiB$/.exec(arg ?? '')?.[1];
  return mib !== undefined && ProvisionSwapMiBSchema.safeParse(Number(mib)).success;
};

const SSHD_FOLDER = '/etc/ssh/';
/** The units sshd runs as: none is reloaded or restarted but by an sshd change set, behind its timed revert. */
const SSH_UNITS: ReadonlySet<string> = new Set(['ssh', 'ssh.service', 'ssh.socket', 'sshd', 'sshd.service']);
const SSHD_RELOAD = ['systemctl', 'reload', 'ssh'];
const LIB = `/var/lib/${exe}`;
/** Where a backup's script goes, and its dumps (deploy Phase 4 plan §3.4). */
const BACKUP_SCRIPTS = `/usr/local/lib/${exe}`;
const BACKUPS = `/var/backups/${exe}/`;
/** The folders the areas make, each with its only mode and owner (review of #318). */
const FOLDERS: readonly (readonly string[])[] = [
  ['-d', '-m', '0755', LIB, `${LIB}/acme`], // the site's ACME challenges
  ['-d', '-m', '0755', '--', LIB],
  ['-d', '-m', '0755', '--', `/etc/ssh/${exe}-keys`],
  ['-d', '-m', '0755', '--', `/etc/${exe}`],
  ['-d', '-m', '0700', '--', COMPOSER_STAGING],
  ['-m', '0600', '--', '/dev/null', SWAP_FILE], // an empty swap file only root reads, before fallocate
  ['-d', '-m', '0755', '--', BACKUP_SCRIPTS],
];
const WORKER_LOGS = `/var/log/${exe}/`;
const SLUG = /^[A-Za-z0-9_-]{1,60}$/;

/** A backup's restore script (WP 15.28): it holds the dump and the app it restores, so it runs with no argument. */
const isRestoreScript = (program: string): boolean => {
  const prefix = `${BACKUP_SCRIPTS}/restore-`;
  return (
    program.startsWith(prefix) &&
    program.endsWith('.sh') &&
    BACKUP_SLUG_PATTERN.test(program.slice(prefix.length, -'.sh'.length))
  );
};

/** A backup's own folder, `/var/backups/<exe>/<slug>`: only root reads its dumps. */
const isBackupFolder = (path: string | undefined): boolean =>
  path !== undefined && path.startsWith(BACKUPS) && BACKUP_SLUG_PATTERN.test(path.slice(BACKUPS.length));

/**
 * The folders `install` makes: a fixed one, the deploy user's /var/www (its own owner only), a worker log folder, or
 * a backup's folder (root's, 0700).
 */
function isFolder(args: readonly string[]): boolean {
  if (FOLDERS.some((shape) => same(args, shape))) return true;
  if (isBackupFolder(args[4]) && same(args, ['-d', '-m', '0700', '--', args[4] ?? ''])) return true;
  const user = args[2] ?? '';
  if (args[1] === '-o')
    return (
      ProvisionDeployUserSchema.safeParse(user).success &&
      same(args, ['-d', '-o', user, '-g', user, '-m', '0755', '--', '/var/www'])
    );
  // areas/workers.ts: root's, readable by the app's own group only.
  const [group = '', log = ''] = args.slice(6);
  return (
    UNIX_NAME.test(group) &&
    log.startsWith(WORKER_LOGS) &&
    SLUG.test(log.slice(WORKER_LOGS.length)) &&
    same(args, ['-d', '-m', '0750', '-o', 'root', '-g', group, log])
  );
}

/**
 * The units the areas enable, start, stop or restart: the services, nginx, Supervisor, fail2ban and the swap unit,
 * and each PHP's FPM. sshd's are reloaded only by an sshd change set, behind its guard (checkSshd).
 */
const UNITS: ReadonlySet<string> = new Set([
  'mysql',
  'mariadb',
  'postgresql',
  'redis-server',
  'nginx',
  'supervisor',
  'fail2ban',
  `${exe}-swap.service`,
]);
const PHP_UNIT = /^php\d{1,2}\.\d{1,2}-fpm$/;
const isUnit = (name: string): boolean => UNITS.has(name) || PHP_UNIT.test(name);

// A server's upkeep (monitor applet design §4.9, WP 16.18). Updates upgrade only installed packages, each pinned to the
// version the plan's simulation found, and keep a hand-edited config file; the job simulates them again before it
// installs anything (apply.sh's job_upgrade_check). A reboot is scheduled a minute out, so it can still be cancelled.
// A restart takes a service by its unit name, but never one whose restart would end the session or the system's own
// plumbing.

/** An upgrade's argv before its pins, `<name>=<version>`. */
export const UPGRADE_ARGV: readonly string[] = [
  'apt-get',
  'install',
  '--only-upgrade',
  '-y',
  '-o',
  'Dpkg::Options::=--force-confold',
];
/** How many packages one upgrade command pins. */
export const PINS_PER_COMMAND = SERVER_ARGV_MAX - UPGRADE_ARGV.length;
const PIN = new RegExp(
  `^${APT_PACKAGE_PATTERN.source.slice(1, -1)}=${MONITOR_PINNED_VERSION_PATTERN.source.slice(1, -1)}$`,
);
/**
 * On the RHEL family, an upgrade's argv before its pins, each a NEVRA (apply.sh's job_dnf_check checks them first). No
 * weak dependency comes in new: what installs is what the plan names, and the packages they require.
 */
export const DNF_UPGRADE_ARGV: readonly string[] = [
  'dnf',
  'upgrade',
  '-y',
  '--setopt=install_weak_deps=False',
];
export const DNF_PINS_PER_COMMAND = SERVER_ARGV_MAX - DNF_UPGRADE_ARGV.length;
export const REBOOT_ARGV: readonly string[] = [
  'shutdown',
  '-r',
  '+1',
  withBrand('Rebooting in a minute, as approved in {brand}. Cancel with: shutdown -c'),
];
/** The units a restart never takes: sshd's, D-Bus, systemd's own, the logins' and the network's. */
const KEEP_RUNNING =
  /^(?:sshd?(?:@.*)?|dbus|dbus-broker|networking|NetworkManager|emergency|rescue|systemd-.+|(?:serial-|container-)?getty@.*|user@.*|user-runtime-dir@.*)\.service$/;
/** {brand}'s own units (a backup, a heartbeat, the swap, the watcher): only their own areas run them. */
const isOwnUnit = (unit: string): boolean => unit.startsWith(`${exe}-`);
export const isRestartable = (unit: string): boolean =>
  RESTART_UNIT_PATTERN.test(unit) && !KEEP_RUNNING.test(unit) && !isOwnUnit(unit);
/**
 * A timer area's unit of this kind (deploy Phase 4 plan §3.4, §3.5): `<exe>-backup-<slug>.<kind>`, or
 * `<exe>-heartbeat-<slug>.<kind>`. No slug ends in `-fail`, so a heartbeat's failure unit is never one: only systemd
 * starts it, when its backup fails.
 */
const isTimerUnit = (name: string, area: 'backup' | 'heartbeat', kind: 'service' | 'timer'): boolean => {
  const prefix = `${exe}-${area}-`;
  const suffix = `.${kind}`;
  return (
    name.startsWith(prefix) &&
    name.endsWith(suffix) &&
    BACKUP_SLUG_PATTERN.test(name.slice(prefix.length, -suffix.length))
  );
};
const isAreaTimer = (name: string): boolean =>
  isTimerUnit(name, 'backup', 'timer') ||
  isTimerUnit(name, 'heartbeat', 'timer') ||
  name === `${MONITOR_WATCH.unit}.timer`;

/**
 * systemctl's argv: daemon-reload, a reload of nginx, a PHP-FPM or sshd, or a unit enabled, started, stopped…; a
 * backup's or a heartbeat's timer enabled, disabled or restarted; a backup's service started without waiting (Run
 * now), and a heartbeat's waited for (Send a test ping).
 */
function isSystemctl(args: readonly string[]): boolean {
  const [verb = '', first = '', second = ''] = args;
  if (args.length === 1) return verb === 'daemon-reload';
  if (args.length === 3)
    return (
      (first === '--now' &&
        ((verb === 'enable' && (isUnit(second) || isAreaTimer(second))) ||
          (verb === 'disable' && isAreaTimer(second)))) ||
      // Run now, without waiting for the dump (review of #403).
      (verb === 'start' && first === '--no-block' && isTimerUnit(second, 'backup', 'service'))
    );
  if (args.length !== 2) return false;
  if (verb === 'reload') return first === 'nginx' || first === 'ssh' || PHP_UNIT.test(first);
  if (verb === 'restart' && isAreaTimer(first)) return true;
  if (verb === 'start' && isTimerUnit(first, 'heartbeat', 'service')) return true;
  if (verb === 'restart' && isRestartable(first)) return true;
  return ['start', 'stop', 'restart'].includes(verb) && isUnit(first);
}

/**
 * A file that holds a secret: a heartbeat's, which holds its URL (deploy Phase 4 plan §3.5),
 * `/etc/<exe>/heartbeat-<slug>[-fail].conf`, or the monitor watcher's channels file (monitor applet design §4.10); or
 * the `.new` file beside one that a write fills before moving it in place. Never a managed path, so no change set
 * holds one as an operation.
 */
export function isSecretFile(path: string): boolean {
  const prefix = `/etc/${exe}/heartbeat-`;
  const file = path.endsWith('.conf.new') ? path.slice(0, -'.new'.length) : path;
  if (file === MONITOR_WATCH.channels) return true;
  if (!file.startsWith(prefix) || !file.endsWith('.conf')) return false;
  const name = file.slice(prefix.length, -'.conf'.length);
  return BACKUP_SLUG_PATTERN.test(name.endsWith('-fail') ? name.slice(0, -'-fail'.length) : name);
}

/**
 * The only argv root runs on a secret file, outside the job (jobs/secrets.ts): the `.new` file beside it made empty,
 * root's and 0600, then `tee` filling it from stdin, so its text is never in a command line, then moved in place in one
 * rename (security review of #416), or discarded; and the file removed when the job it was written for didn't start.
 */
export function secretFileArgv(
  path: string,
): Record<'empty' | 'fill' | 'move' | 'discard' | 'remove', string[]> {
  if (!isSecretFile(path) || !path.endsWith('.conf')) throw new Error(`${path} is not a secret file`);
  const fresh = `${path}.new`;
  return {
    empty: ['install', '-m', '0600', '-o', 'root', '-g', 'root', '/dev/null', fresh],
    fill: ['tee', '--', fresh],
    move: ['mv', '-f', '--', fresh, path],
    discard: ['rm', '-f', '--', fresh],
    remove: ['rm', '-f', '--', path],
  };
}

/** The monitor login's own commands (monitor applet design §4.8): one fixed argv each, for its one fixed name. */
const MONITOR_GROUPS = MONITOR_READ.groups.join(',');
const MONITOR_USERADD = [
  '--system',
  '--create-home',
  '--home-dir',
  MONITOR_READ.home,
  '--shell',
  '/bin/bash',
  '--groups',
  MONITOR_GROUPS,
  '--',
  MONITOR_READ.user,
];

/**
 * The programs allowed only in the exact argv the areas need, as a link is: the folders, the staging files and the
 * units (review of #318), and provisioning's own (deploy Phase 3 plan §3.2: a user without sudo or a password, the swap
 * file, the clock, sshd's own check, and Composer's verified installer from its two fixed URLs). Each value in them is
 * the contract's own check (a deploy user's name, a time zone, a swap size). The monitor login's are fixed: made in
 * `adm` and `systemd-journal` only, its sudoers file checked with visudo, and removed (monitorAccess).
 */
const SHAPES: ReadonlyMap<string, (args: readonly string[]) => boolean> = new Map([
  ['install', isFolder],
  [
    'rm',
    (args) =>
      same(args, ['-f', '--', COMPOSER_SETUP, COMPOSER_SIG]) ||
      (isBackupFolder(args[2]) && same(args, ['-rf', '--', args[2] ?? ''])) || // a backup's dumps, on purge
      same(args, ['-rf', '--', MONITOR_WATCH.stateDir]), // what the monitor watcher kept, once it is removed
  ],
  ['systemctl', isSystemctl],
  [
    'useradd',
    (args) =>
      same(args, MONITOR_USERADD) ||
      (same(args.slice(0, -1), ['--create-home', '--user-group', '--shell', '/bin/bash', '--']) &&
        ProvisionDeployUserSchema.safeParse(args.at(-1)).success &&
        args.at(-1) !== MONITOR_READ.user),
  ],
  ['usermod', (args) => same(args, ['--append', '--groups', MONITOR_GROUPS, '--', MONITOR_READ.user])],
  ['visudo', (args) => same(args, ['-cf', MONITOR_READ.sudoers])],
  ['userdel', (args) => same(args, ['--force', '--remove', '--', MONITOR_READ.user])],
  [
    'fallocate',
    (args) =>
      args.length === 4 && args[0] === '-l' && swapSize(args[1]) && same(args.slice(2), ['--', SWAP_FILE]),
  ],
  ['mkswap', (args) => same(args, ['--', SWAP_FILE])],
  [
    'timedatectl',
    (args) =>
      same(args, ['set-ntp', 'true']) ||
      (args.length === 2 && args[0] === 'set-timezone' && ProvisionTimezoneSchema.safeParse(args[1]).success),
  ],
  ['sshd', (args) => same(args, ['-t'])],
  [
    'apt-get',
    (args) =>
      args.length > UPGRADE_ARGV.length - 1 &&
      same(args.slice(0, UPGRADE_ARGV.length - 1), UPGRADE_ARGV.slice(1)) &&
      args.slice(UPGRADE_ARGV.length - 1).every((pin) => PIN.test(pin)),
  ],
  [
    'dnf',
    (args) =>
      args.length > DNF_UPGRADE_ARGV.length - 1 &&
      same(args.slice(0, DNF_UPGRADE_ARGV.length - 1), DNF_UPGRADE_ARGV.slice(1)) &&
      args.slice(DNF_UPGRADE_ARGV.length - 1).every((pin) => NEVRA_PATTERN.test(pin)),
  ],
  ['shutdown', (args) => same(args, REBOOT_ARGV.slice(1))],
  [
    'curl',
    (args) =>
      args.length === CURL.length + 2 &&
      same(args.slice(0, CURL.length), CURL) &&
      DOWNLOADS.get(args[CURL.length] ?? '') === args[CURL.length + 1],
  ],
  [
    'php',
    (args) =>
      same(args, ['-r', COMPOSER_VERIFY, '--', COMPOSER_SETUP, COMPOSER_SIG]) ||
      same(args, [COMPOSER_SETUP, '--quiet', '--install-dir=/usr/local/bin', '--filename=composer']),
  ],
]);

/**
 * Where root reads a deploy log (deploy Phase 4 plan §3.2): a site's nginx logs, a PHP version's FPM log, and a worker's
 * under its site's folder. The shapes root runs to read them are the shared ones (servers/logs/shapes.ts).
 */
export const DEPLOY_ROOT_LOGS = new RegExp(
  `^(?:/var/log/nginx/[A-Za-z0-9_-]{1,120}\\.(?:access|error)\\.log|/var/log/php\\d{1,2}\\.\\d{1,2}-fpm\\.log|` +
    `${WORKER_LOGS.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[A-Za-z0-9_-]{1,60}/${DEPLOY_PROCESS_NAME_PATTERN.source.slice(1, -1)}\\.log)$`,
);

/** Managed files are root's, readable by all; the renewal hook is a script, 0755 (§3.4). */
const MODES: ReadonlySet<string> = new Set(['0644', '0755']);
const SITE_AVAILABLE = /^\/etc\/nginx\/sites-available\/[A-Za-z0-9_-]{1,120}\.conf$/;
const SITE_ENABLED = /^\/etc\/nginx\/sites-enabled\/[A-Za-z0-9_-]{1,120}\.conf$/;
const SHA256 = /^[0-9a-f]{64}$/;

/** A firewall change set's guard, as its job arms it (§3.5; areas/firewall.ts plans it). */
export interface FirewallGuard {
  kind?: 'firewall';
  /** SHA-256 of /etc/ufw/user.rules and user6.rules as planned: the job refuses `changedSincePlan` otherwise. */
  hashes: { v4: string; v6: string };
  /** How long after arming the timed revert puts the rules back, unless a new connection confirmed the change. */
  seconds: number;
}

/**
 * An sshd change set's guard (deploy Phase 3 plan §3.5): every login that stays, where this machine connects from,
 * and the settings `sshd -T` must give each of them before anything is reloaded.
 */
export interface SshdGuard {
  kind: 'sshd';
  /** How long after arming the timed revert puts sshd's files back, unless new sessions confirmed the change. */
  seconds: number;
  /** The logins that stay: the Server record's own user, then the deploy user. */
  logins: string[];
  /** This machine's address as the Server sees it (`$SSH_CONNECTION`'s first field), for `sshd -T -C`. */
  client: string;
  /** The address and port sshd answered on (its third and fourth fields), so Match LocalAddress and LocalPort apply. */
  local: { address: string; port: number };
  /** `keyword value` lines, the keyword lowercase as `sshd -T` prints it. */
  expect: string[];
}

export type JobGuard = FirewallGuard | SshdGuard;

/** A line as `sshd -T` prints it: a lowercase keyword, a space, and printable ASCII. */
const SSHD_LINE = /^[a-z]{1,64} [ -~]{1,512}$/;
const MAX_LOGINS = 8;

export interface JobScriptInput {
  jobId: string;
  marker: string;
  /** The job's files in its run folder (jobFiles). */
  files: DetachedFiles;
  lockDir: string;
  /** Who applies it, as the lock's owner names them (deployer()). */
  by: string;
  privilege: RootPrivilege;
  operations: readonly ServerOperation[];
  /** A firewall change set's guard: required with ufw argv, refused without. */
  guard?: JobGuard;
  /**
   * The secret files the core wrote before the job (deploy Phase 4 plan §3.5), each with whether it was new: `verify`
   * checks each is root's, 0600 and no link, and a failed job removes the new ones.
   */
  secrets?: readonly { path: string; isNew: boolean }[];
  /** Secret files the job removes once it has ended well. */
  dropSecrets?: readonly string[];
}

export type Phase = 'packages' | 'before' | 'files' | 'validate' | 'reload' | 'after';
const PHASES: readonly Phase[] = ['packages', 'before', 'files', 'validate', 'reload', 'after'];

/** The link a `link` command makes or removes: `ln -sfn -- <site file> <link>` or `rm -f -- <link>`. */
function linkOf(argv: readonly string[]): { link: string; target: string | null } {
  const [program, flags, dashes, first, second, ...rest] = argv;
  const link = program === 'ln' ? second : first;
  const shaped =
    rest.length === 0 &&
    dashes === '--' &&
    ((program === 'ln' &&
      flags === '-sfn' &&
      SITE_AVAILABLE.test(first ?? '') &&
      isManagedPath(first ?? '')) ||
      (program === 'rm' && flags === '-f' && second === undefined));
  if (
    !shaped ||
    link === undefined ||
    !SITE_ENABLED.test(link) ||
    !isManagedPath(link.replace('-enabled/', '-available/'))
  )
    throw new Error('A link command makes or removes one managed site’s link in sites-enabled');
  return { link, target: program === 'ln' ? (first ?? null) : null };
}

/** `systemctl daemon-reload`: systemd reads its units again, and a broken one fails only itself, so nothing validates it. */
const isDaemonReload = (op: ServerOperation): boolean =>
  op.kind === 'command' && same(op.argv, ['systemctl', 'daemon-reload']);

/** A folder `install -d` makes (isFolder checked its shape). */
const isFolderCommand = (op: ServerOperation): boolean =>
  op.kind === 'command' && op.argv[0] === 'install' && op.argv[1] === '-d';

function phaseOf(op: ServerOperation, seenFiles: boolean): Phase {
  if (op.kind === 'packages') return 'packages';
  if (op.kind === 'file') return 'files';
  switch (op.why) {
    case 'link':
      return 'files';
    case 'validate':
      return 'validate';
    case 'reload':
      return 'reload';
    default:
      return seenFiles ? 'after' : 'before';
  }
}

/**
 * Each operation's phase, checked: in PHASES' order, commands on one side of the files only. A change set that makes
 * the folders its files go in and runs commands after them (a backup's timer, enabled once its script is there:
 * areas/backup.ts) makes those folders in its files step, so its one `commands` step is the one after; a revert leaves
 * a folder it made, as it does a command run before the files.
 */
function phases(operations: readonly ServerOperation[]): Phase[] {
  const list: Phase[] = [];
  let seenFiles = false;
  for (const op of operations) {
    const phase = phaseOf(op, seenFiles);
    if (phase === 'files' || phase === 'validate' || phase === 'reload') seenFiles = true;
    const last = list.at(-1);
    if (last !== undefined && PHASES.indexOf(phase) < PHASES.indexOf(last))
      throw new Error(`A change set's operations are out of order: ${phase} after ${last}`);
    list.push(phase);
  }
  if (list.includes('before') && list.includes('after')) {
    if (operations.some((op, index) => list[index] === 'before' && !isFolderCommand(op)))
      throw new Error(
        'A change set’s commands are out of order: they run before its files or after its reloads, not both',
      );
    list.forEach((phase, index) => {
      if (phase === 'before') list[index] = 'files';
    });
  }
  if (list.filter((phase) => phase === 'packages').length > 1)
    throw new Error('A change set has one packages operation');
  const reloads = operations.filter((_, index) => list[index] === 'reload');
  if (
    list.includes('files') &&
    reloads.length > 0 &&
    !reloads.every(isDaemonReload) &&
    !list.includes('validate')
  )
    throw new Error('A change set that reloads files it wrote must validate them first');
  return list;
}

/**
 * Composer's installer runs only as deploy Phase 3 plan §1.2 item 9 says (review of #318): each file downloaded once, both
 * before the installer is checked against the signature, then the installer run, and nothing downloaded after the check.
 */
function checkComposer(operations: readonly ServerOperation[]): void {
  const at = (test: (argv: readonly string[]) => boolean): number[] =>
    operations.flatMap((op, index) => (op.kind === 'command' && test(op.argv) ? [index] : []));
  const runs = at((argv) => argv[0] === 'php' && argv[1] === COMPOSER_SETUP);
  if (runs.length === 0) return;
  const downloads = at((argv) => argv[0] === 'curl');
  const of = (file: string) => at((argv) => argv[0] === 'curl' && argv[CURL.length + 1] === file);
  const [setup, sig, check] = [
    of(COMPOSER_SETUP),
    of(COMPOSER_SIG),
    at((argv) => argv[0] === 'php' && argv[1] === '-r'),
  ];
  const verified = check.length === 1 ? check[0]! : -1;
  if (
    runs.length !== 1 ||
    setup.length !== 1 ||
    sig.length !== 1 ||
    verified === -1 ||
    !downloads.every((index) => index < verified) ||
    verified > runs[0]!
  )
    throw new Error(
      'A change set runs Composer’s installer only after both downloads and its check against the signature, with nothing downloaded after the check',
    );
}

/** Every package an upgrade pins, `<name>=<version>`, in its commands' order. */
const pinsOf = (operations: readonly ServerOperation[]): string[] =>
  operations.flatMap((op) =>
    op.kind === 'command' && op.argv[0] === 'apt-get' ? op.argv.slice(UPGRADE_ARGV.length) : [],
  );

/** Every NEVRA a dnf upgrade pins, in its commands' order. */
const dnfPinsOf = (operations: readonly ServerOperation[]): string[] =>
  operations.flatMap((op) =>
    op.kind === 'command' && op.argv[0] === 'dnf' ? op.argv.slice(DNF_UPGRADE_ARGV.length) : [],
  );

/** An upgrade's program: apt's, or dnf's on the RHEL family. */
const UPGRADES = new Set(['apt-get', 'dnf']);

/**
 * An upgrade or a reboot is a change set of its own: an upgrade's are all `install` commands, which pin each package
 * once between them; a reboot is its one command.
 */
function checkUpkeep(operations: readonly ServerOperation[]): void {
  const runs = (op: ServerOperation, program: string) => op.kind === 'command' && op.argv[0] === program;
  if (operations.some((op) => runs(op, 'shutdown')) && operations.length !== 1)
    throw new Error('A reboot is a change set of its own');
  const program = operations.find((op) => op.kind === 'command' && UPGRADES.has(op.argv[0] ?? ''));
  if (program?.kind !== 'command') return;
  if (!operations.every((op) => runs(op, program.argv[0]!) && op.kind === 'command' && op.why === 'install'))
    throw new Error('An upgrade is a change set of its own, of install commands of one package manager');
  const names = [
    ...pinsOf(operations).map((pin) => pin.slice(0, pin.indexOf('='))),
    ...dnfPinsOf(operations),
  ];
  if (new Set(names).size !== names.length) throw new Error('An upgrade pins each package once');
}

/**
 * The engine's operations, checked where they meet bash (and when a change set is planned): each valid, files only at
 * managed paths and root's with a managed mode, commands only of allowed programs, links only a managed site's, in
 * order. Answers each operation's phase.
 */
export function checkOperations(operations: readonly ServerOperation[]): Phase[] {
  if (operations.length > SERVER_OPERATIONS_MAX) throw new Error('A change set has too many operations');
  for (const op of operations) {
    ServerOperationSchema.parse(op);
    if (op.kind === 'file') {
      if (!isManagedPath(op.path)) throw new Error(`${op.path} is not a managed path`);
      if (op.owner !== 'root' || op.group !== 'root')
        throw new Error(`${op.path} must be owned by root:root`);
      // The monitor login's files have exactly their own modes (its sudoers file 0440, as visudo writes them).
      if (managedArea(op.path) === 'monitorAccess' ? op.mode !== managedMode(op.path) : !MODES.has(op.mode))
        throw new Error(`${op.path} must have mode 0644 or 0755, or the monitor login's file's own`);
      if ((op.before === null) !== (op.beforeHash === null))
        throw new Error('A file’s hash goes with its text');
      if (op.after?.includes('\u0000')) throw new Error('A managed file can’t hold NUL');
    } else if (op.kind === 'command') {
      const program = op.argv[0] ?? '';
      const shape = SHAPES.get(program);
      if ((program === 'ufw') !== (op.why === 'firewall'))
        throw new Error('ufw runs only as a firewall command, and a firewall command only runs ufw');
      if (op.why === 'link') linkOf(op.argv);
      else if (program === 'ln') throw new Error('ln runs only as a link command, for a managed site’s link');
      else if (
        program === 'systemctl' &&
        op.argv.some((arg) => SSH_UNITS.has(arg)) &&
        !same(op.argv, SSHD_RELOAD)
      )
        throw new Error('sshd is reloaded only with systemctl reload ssh, behind its timed revert');
      else if (isRestoreScript(program)) {
        if (op.argv.length !== 1) throw new Error('A restore script runs with no argument');
      } else if (shape !== undefined) {
        if (!shape(op.argv.slice(1)))
          throw new Error(
            `A change set runs ${program} only in the shapes its areas need: this argv isn’t allowed`,
          );
      } else if (!PROGRAMS.has(program) && !PHP_FPM.test(program))
        throw new Error(`A change set may not run ${program}: only the programs its areas drive are allowed`);
    }
  }
  checkComposer(operations);
  checkUpkeep(operations);
  return phases(operations);
}

function check(input: JobScriptInput): Phase[] {
  checkMarker(input.marker, 'A job marker');
  if (!DEPLOY_ID_PATTERN.test(input.jobId)) throw new Error('A job id is one path segment');
  checkRunDir(input.files.runDir);
  if (!input.files.runDir.endsWith(`/${input.jobId}`)) throw new Error('The run folder is another job’s');
  if (!PLAIN_PATH.test(input.lockDir)) throw new Error('The lock folder is a plain absolute path');
  const phaseList = checkOperations(input.operations);
  for (const path of [...(input.secrets ?? []).map((secret) => secret.path), ...(input.dropSecrets ?? [])])
    if (!isSecretFile(path)) throw new Error(`${path} is not a secret file`);
  if ((input.secrets?.length ?? 0) + (input.dropSecrets?.length ?? 0) > 0 && input.guard !== undefined)
    throw new Error('A guarded change set writes no heartbeat’s file');
  const ufw = input.operations.filter((op) => op.kind === 'command' && op.why === 'firewall').length;
  const { guard } = input;
  checkSshd(input.operations, phaseList, guard?.kind === 'sshd' ? guard : undefined);
  if (guard?.kind === 'sshd') return phaseList;
  if (guard === undefined) {
    if (ufw > 0) throw new Error('A firewall change set arms its timed revert before any ufw command');
  } else {
    if (ufw === 0) throw new Error('A firewall guard goes with ufw commands');
    if (ufw !== input.operations.length) throw new Error('A firewall change set holds only ufw commands');
    if (!SHA256.test(guard.hashes.v4) || !SHA256.test(guard.hashes.v6))
      throw new Error('A firewall guard names the SHA-256 of ufw’s rule files');
    if (!Number.isInteger(guard.seconds) || guard.seconds < 1 || guard.seconds > 3600)
      throw new Error('A firewall guard’s revert fires within an hour');
  }
  return phaseList;
}

/**
 * sshd's files change only behind its guard (deploy Phase 3 plan §3.5, review of #318): a file under /etc/ssh/, or a
 * reload of sshd, is refused without one. With one, the change set is sshd's alone: files under /etc/ssh/, the
 * commands before them, `sshd -t` among its validators, and `systemctl reload ssh` as its one reload.
 */
function checkSshd(
  operations: readonly ServerOperation[],
  phaseList: readonly Phase[],
  guard: SshdGuard | undefined,
) {
  const files = operations.flatMap((op) => (op.kind === 'file' ? [op] : []));
  const commands = operations.flatMap((op, index) =>
    op.kind === 'command' ? [{ op, phase: phaseList[index] }] : [],
  );
  const touchesSsh = files.some((op) => op.path.startsWith(SSHD_FOLDER));
  const sshUnit = commands.some(
    ({ op }) => op.argv[0] === 'systemctl' && op.argv.slice(1).some((arg) => SSH_UNITS.has(arg)),
  );
  if (guard === undefined) {
    if (touchesSsh)
      throw new Error('A change set that writes under /etc/ssh/ arms sshd’s timed revert first');
    if (sshUnit) throw new Error('sshd is reloaded or restarted only behind its timed revert');
    return;
  }
  if (!Number.isInteger(guard.seconds) || guard.seconds < 1 || guard.seconds > 3600)
    throw new Error('An sshd guard’s revert fires within an hour');
  if (
    guard.logins.length === 0 ||
    guard.logins.length > MAX_LOGINS ||
    new Set(guard.logins).size !== guard.logins.length ||
    !guard.logins.every((login) => UNIX_NAME.test(login))
  )
    throw new Error('An sshd guard names each login that stays once, by its user name');
  if (!isCidr(guard.client) || guard.client.includes('/'))
    throw new Error('An sshd guard names the address this machine connects from');
  if (
    !isCidr(guard.local.address) ||
    guard.local.address.includes('/') ||
    !Number.isInteger(guard.local.port) ||
    guard.local.port < 1 ||
    guard.local.port > 65_535
  )
    throw new Error('An sshd guard names the address and port sshd answered on');
  if (
    guard.expect.length === 0 ||
    guard.expect.length > MAX_LOGINS * 2 ||
    !guard.expect.every((line) => SSHD_LINE.test(line))
  )
    throw new Error('An sshd guard expects `keyword value` lines as sshd -T prints them');
  if (files.length === 0 || !files.every((op) => op.path.startsWith(SSHD_FOLDER)))
    throw new Error('An sshd change set writes sshd’s files, and only those');
  if (
    operations.some((op) => op.kind === 'packages') ||
    commands.some(({ op }) => op.why === 'firewall' || op.why === 'link')
  )
    throw new Error('An sshd change set installs nothing and changes no firewall or link');
  if (commands.some(({ phase }) => phase === 'after'))
    throw new Error('An sshd change set runs no command after its reload');
  if (!commands.some(({ op, phase }) => phase === 'validate' && op.argv.join(' ') === 'sshd -t'))
    throw new Error('An sshd change set checks its files with sshd -t');
  const reloads = commands.filter(({ phase }) => phase === 'reload');
  if (reloads.length !== 1 || reloads[0]!.op.argv.join(' ') !== SSHD_RELOAD.join(' '))
    throw new Error('An sshd change set reloads sshd once, with systemctl reload ssh');
  // Nothing else may make sshd read the new files before the check and the arm (review of #320).
  const units = commands.filter(
    ({ op }) => op.argv[0] === 'systemctl' && op.argv.slice(1).some((arg) => SSH_UNITS.has(arg)),
  );
  if (units.length !== 1 || units[0] !== reloads[0])
    throw new Error('An sshd change set names sshd’s units only in its one reload');
}

const assign = (name: string, value: string): string => `${name}=${shellQuote(value)}`;
const list = (name: string, values: readonly string[]): string =>
  `${name}=(${values.map((value) => shellQuote(value)).join(' ')})`;
/** An array with each value at its operation's index. */
const indexed = (name: string, entries: ReadonlyArray<[number, string]>): string =>
  `${name}=(${entries.map(([index, value]) => `[${index}]=${shellQuote(value)}`).join(' ')})`;

/** The job's bash script and the steps it runs, in order. Pure: the same input gives the same text. */
export function buildJobScript(input: JobScriptInput): { text: string; steps: ServerJobStepId[] } {
  const phaseList = check(input);
  const { operations } = input;
  const files: Array<[number, Extract<ServerOperation, { kind: 'file' }>]> = [];
  const commands: Array<[number, Extract<ServerOperation, { kind: 'command' }>]> = [];
  operations.forEach((op, index) => {
    if (op.kind === 'file') files.push([index, op]);
    else if (op.kind === 'command') commands.push([index, op]);
  });
  const packages = operations.find((op) => op.kind === 'packages');
  const pins = pinsOf(operations);
  const dnfPins = dnfPinsOf(operations);
  const argv: string[] = [];
  const argvAt: Array<[number, string]> = [];
  for (const [index, op] of commands) {
    argvAt.push([index, String(argv.length)]);
    argv.push(...op.argv);
  }
  const ofPhase = (phase: Phase) =>
    commands.filter(([index]) => phaseList[index] === phase).map(([index]) => String(index));

  const assignments = [
    assign('JOB_ID', input.jobId),
    assign('JOB_MARKER', input.marker),
    assign('JOB_RUN', input.files.runDir),
    assign('JOB_PID', input.files.pid),
    assign('JOB_STATUS', input.files.status),
    assign('JOB_LOCK', input.lockDir),
    assign('JOB_BY_JSON', JSON.stringify(input.by)),
    `JOB_SUDO=${input.privilege === 'sudo' ? 'true' : 'false'}`,
    `JOB_TIMEOUT_SECONDS=${JOB_TIMEOUT_SECONDS}`,
    list(
      'JOB_FILES',
      files.map(([index]) => String(index)),
    ),
    indexed(
      'JOB_PATH',
      files.map(([index, op]) => [index, op.path]),
    ),
    indexed(
      'JOB_BEFORE_HASH',
      files.map(([index, op]) => [index, op.beforeHash ?? '']),
    ),
    indexed(
      'JOB_WRITE',
      files.map(([index, op]) => [index, op.after === null ? '0' : '1']),
    ),
    indexed(
      'JOB_AFTER',
      files.map(([index, op]) => [index, op.after ?? '']),
    ),
    indexed(
      'JOB_OWNER',
      files.map(([index, op]) => [index, op.owner]),
    ),
    indexed(
      'JOB_GROUP',
      files.map(([index, op]) => [index, op.group]),
    ),
    indexed(
      'JOB_MODE',
      files.map(([index, op]) => [index, op.mode]),
    ),
    list('JOB_ARGV', argv),
    indexed('JOB_ARGV_AT', argvAt),
    indexed(
      'JOB_ARGC',
      commands.map(([index, op]) => [index, String(op.argv.length)]),
    ),
    indexed(
      'JOB_CMD_SUDO',
      commands.map(([index, op]) => [index, op.sudo ? '1' : '0']),
    ),
    indexed(
      'JOB_LINK',
      commands.flatMap(([index, op]) =>
        op.why === 'link' ? [[index, linkOf(op.argv).link] as [number, string]] : [],
      ),
    ),
    list('JOB_VALIDATE', ofPhase('validate')),
    list('JOB_RELOAD', ofPhase('reload')),
    list('JOB_INSTALL', packages?.install ?? []),
    list('JOB_REMOVE', packages?.remove ?? []),
    list('JOB_SOURCES', packages?.sources ?? []),
    list('JOB_PINS', pins),
    list('JOB_DNF_PINS', dnfPins),
    assign('JOB_DNF_AWK', CHECK_UPDATE_AWK),
    list(
      'JOB_SECRETS',
      (input.secrets ?? []).map((secret) => secret.path),
    ),
    list(
      'JOB_SECRETS_NEW',
      (input.secrets ?? []).map((secret) => (secret.isNew ? '1' : '0')),
    ),
    list('JOB_SECRETS_DROP', input.dropSecrets ?? []),
    ...(input.guard === undefined
      ? []
      : input.guard.kind === 'sshd'
        ? [
            `JOB_GUARD_SECONDS=${input.guard.seconds}`,
            list('JOB_SSHD_LOGINS', input.guard.logins),
            assign('JOB_SSHD_CLIENT', input.guard.client),
            assign('JOB_SSHD_LADDR', input.guard.local.address),
            `JOB_SSHD_LPORT=${input.guard.local.port}`,
            list('JOB_SSHD_EXPECT', input.guard.expect),
          ]
        : [
            list('JOB_UFW_HASH', [input.guard.hashes.v4, input.guard.hashes.v6]),
            `JOB_GUARD_SECONDS=${input.guard.seconds}`,
          ]),
  ];

  const steps: ServerJobStepId[] = ['lock'];
  const body: string[] = ['job_lock'];
  if (input.guard !== undefined && input.guard.kind !== 'sshd') {
    steps.push('verify', 'commands', 'guard', 'unlock');
    body.push(
      'job_fw_verify',
      'job_begin commands',
      'job_fw_arm',
      ...commands.map(([index]) => `job_fw_command ${index}`),
      'job_end commands',
      'job_fw_guard',
    );
    return { text: jobText(input.jobId, assignments, body), steps };
  }
  if (files.length > 0 || (input.secrets?.length ?? 0) > 0 || pins.length > 0 || dnfPins.length > 0) {
    steps.push('verify');
    body.push('job_verify');
  }
  const run = (step: ServerJobStepId, phase: Phase, begin = `job_begin ${step}`) => {
    const indexes = phaseList.flatMap((p, index) => (p === phase ? [index] : []));
    if (indexes.length === 0) return;
    steps.push(step);
    body.push(begin);
    for (const index of indexes) {
      const op = operations[index] as ServerOperation;
      body.push(
        op.kind === 'file'
          ? `job_file ${index}`
          : op.kind === 'command' && op.why === 'link'
            ? `job_link ${index}`
            : op.kind === 'command' && UPGRADES.has(op.argv[0] ?? '')
              ? `job_upgrade ${index}`
              : `job_command ${index}`,
      );
    }
    body.push(`job_end ${step}`);
  };
  if (packages !== undefined) {
    steps.push('packages');
    body.push('job_packages');
  }
  run('commands', 'before');
  run('files', 'files', 'job_files_begin');
  run('validate', 'validate');
  run('reload', 'reload', 'job_reload_begin');
  run('commands', 'after');
  // An upgrade's dependencies, marked as such again once every upgrade ran (apply.sh's job_upgrade_marks).
  if (pins.length > 0) body.splice(body.lastIndexOf('job_end commands'), 0, 'job_upgrade_marks');
  if (input.guard?.kind === 'sshd') {
    // sshd's settings are checked last in `validate`, and the revert armed first in `reload` (checkSshd made sure
    // both steps are there): nothing reloads sshd before its revert can put the files back.
    body.splice(body.indexOf('job_end validate'), 0, 'job_sshd_check');
    body.splice(body.indexOf('job_reload_begin') + 1, 0, 'job_sshd_arm');
    steps.push('guard');
    body.push('job_sshd_guard');
  }
  if ((input.dropSecrets?.length ?? 0) > 0) body.push('job_secrets_drop');
  steps.push('unlock');
  return { text: jobText(input.jobId, assignments, body), steps };
}

const jobText = (jobId: string, assignments: readonly string[], body: readonly string[]): string =>
  [
    '#!/usr/bin/env bash',
    `# job ${jobId}: server changes written by the deploy applet, run detached on this server.`,
    ...assignments,
    LIBRARY.trimEnd(),
    ...body,
    'JOB_DONE=true',
    '',
  ].join('\n');
