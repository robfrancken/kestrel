import { isLogRead, LOG_STAT_FORMAT, logFolders, sameArgv } from '#core/servers/logs/shapes';

// The values the monitor applet's reads put into a command (monitor applet design §4.4, MON-17): each checked against
// its pattern before it goes into a script, as a shellQuote'd assignment. A value read from the Server that would go
// back into a command (a unit, a container, a journal cursor, a path from nginx's files) is checked here first; a
// path that fails stays listed as `unusualPath` and is never read. monitor.sh checks units and paths it finds itself
// against the same patterns.
//
// Root runs only the argv below, each through `sudo -n --`: constant reads (Supervisor, Docker, needrestart,
// Livepatch), the shared log shapes (servers/logs/shapes.ts) of paths this applet's discovery finds in root's log
// folders, and `stat` of those paths' inode and size, for rotation.

/** A unit: never starting with `-`, so it can't read as an option (as the contract's MONITOR_UNIT_PATTERN). */
export const UNIT_PATTERN = /^[A-Za-z0-9@:._\\][A-Za-z0-9@:._\\-]{0,199}\.(?:service|timer)$/;
export const CONTAINER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
export const CURSOR_PATTERN = /^[A-Za-z0-9=;_-]{1,512}$/;
export const HOST_PATTERN = /^(?!-)[A-Za-z0-9.-]{1,253}$/;
export const DPKG_PACKAGE_PATTERN = /^[a-z0-9][a-z0-9+.-]{0,99}$/;
/** Never starting with `-` either: a name goes into the copy command's argv (`dnf upgrade --security <names>`). */
export const RPM_PACKAGE_PATTERN = /^[A-Za-z0-9_+][A-Za-z0-9._+-]{0,99}$/;
/** A log source's id, as the core names them (`nginx:shop.access`, `app:/var/www/shop`). */
export const SOURCE_ID_PATTERN = /^[A-Za-z0-9:._/@+-]{1,256}$/;
const PATH_CHARACTERS = /^\/[A-Za-z0-9._/@+-]{1,1023}$/;
const PATH_ROOTS = ['/var/log/', '/var/www/', '/srv/', '/opt/'];
const HOME = /^\/home\/[A-Za-z0-9._-]{1,64}\//;

/** Absolute, plain characters, and no `.` or `..` segment: a deploy path from the server-apps seam is one. */
export const isPlainAbsolute = (path: string): boolean =>
  PATH_CHARACTERS.test(path) && !path.split('/').some((part) => part === '.' || part === '..');

/**
 * Whether `path` is one the core may read: plain (isPlainAbsolute), under /var/log/, /var/www/, /srv/,
 * /home/<user>/, /opt/, or one of `appPaths` (the deploy paths the server-apps seam names).
 */
export function isPlainPath(path: string, appPaths: readonly string[] = []): boolean {
  if (!isPlainAbsolute(path)) return false;
  return (
    PATH_ROOTS.some((root) => path.startsWith(root)) ||
    HOME.test(path) ||
    appPaths.some((app) => path.startsWith(`${app}/`))
  );
}

/**
 * The logs root may read: those discovery finds by its fixed patterns, and their `.1`, never a path the user added.
 * nginx's, PHP-FPM's, the databases' and Redis's, auth's, Supervisor's and unattended-upgrades'.
 */
export const MONITOR_ROOT_LOGS = new RegExp(
  '^(?:' +
    [
      '/var/log/nginx/[A-Za-z0-9._-]{1,120}\\.log',
      '/var/log/php[0-9.]{0,5}-fpm\\.log',
      '/var/log/php-fpm/(?:error|www-error)\\.log',
      '/var/log/mysql/error\\.log',
      '/var/log/mariadb/mariadb\\.log',
      '/var/log/postgresql/[A-Za-z0-9._-]{1,120}\\.log',
      '/var/log/redis/redis(?:-server)?\\.log',
      '/var/log/(?:auth\\.log|secure)',
      '/var/log/supervisor/[A-Za-z0-9._-]{1,120}\\.log',
      '/var/log/unattended-upgrades/unattended-upgrades\\.log',
    ].join('|') +
    ')(?:\\.1)?$',
);

const INODE_FORMAT = '%i %s %n';
/** Supervisor's programs and Docker's containers, as root (§4.4 "Services"). */
export const SUPERVISOR_ARGV = ['supervisorctl', 'status'];
export const DOCKER_FORMAT = '{{.Names}}\t{{.Image}}\t{{.State}}\t{{.Status}}';
export const DOCKER_ARGV = ['docker', 'ps', '-a', '--no-trunc', '--format', DOCKER_FORMAT];
export const NEEDRESTART_ARGV = ['needrestart', '-b'];
export const LIVEPATCH_ARGV = ['canonical-livepatch', 'status', '--format', 'json'];
const CONSTANT_READS = [SUPERVISOR_ARGV, DOCKER_ARGV, NEEDRESTART_ARGV, LIVEPATCH_ARGV];

/** The check's `stat` of root's sources, each after every folder from /var/log down to it (the shared shape). */
export const checkArgv = (paths: readonly string[]): string[] => [
  'stat',
  '-c',
  LOG_STAT_FORMAT,
  '--',
  ...paths.flatMap((path) => [...logFolders(path), path]),
];

/** Root's sources' inode and size, for rotation. */
export const inodeArgv = (paths: readonly string[]): string[] => ['stat', '-c', INODE_FORMAT, '--', ...paths];

/** Whether root may run `argv` for this applet: one of the shapes above, of paths in `paths` only. */
export function isRootRead(argv: readonly string[], paths: ReadonlySet<string>): boolean {
  if (CONSTANT_READS.some((read) => sameArgv(argv, read))) return true;
  if (argv[0] === 'stat' && argv[1] === '-c' && argv[2] === INODE_FORMAT && argv[3] === '--') {
    const files = argv.slice(4);
    return files.length > 0 && files.every((path) => paths.has(path) && MONITOR_ROOT_LOGS.test(path));
  }
  return isLogRead(argv, paths, MONITOR_ROOT_LOGS);
}
