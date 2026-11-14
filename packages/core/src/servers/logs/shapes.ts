import { DEPLOY_LOG_FOLLOW_MAX_SECONDS } from '@suite/contracts';

// The only argv root runs to read a log on a Server (deploy Phase 4 plan §3.2, review focus 3; monitor applet design
// §3, §4.4: shared by the applets that read a Server's logs): `stat` of each file after every folder from /var/log down
// to it, `tail` from a byte, and a follow that `timeout` ends, each of a path the core resolved itself and the applet's
// own pattern allows, never a path a window sends. Each runs as `sudo -n -- <argv>`; the cut and the mask after it run
// as the login, never as root. No change set runs them.

/**
 * `stat`'s format for a log read's check: the name, owner, group, mode, link count, size and type of each file and
 * folder, links not followed, so the core reads only a regular file with one name, in folders from /var/log down that
 * only root (or Ubuntu's syslog group) can write.
 */
export const LOG_STAT_FORMAT = '%n %U %G %a %h %s %F';
const LOG_ROOT = '/var/log';
const LOG_FROM_BYTE = /^\+[1-9]\d{0,15}$/;
const LOG_FOLLOW = ['timeout', String(DEPLOY_LOG_FOLLOW_MAX_SECONDS), 'tail', '-n', '0', '-F', '--'];

/** Whether two argv are the same words in the same order. */
export const sameArgv = (args: readonly string[], expected: readonly string[]): boolean =>
  args.length === expected.length && args.every((arg, index) => arg === expected[index]);

/** The folders from /var/log down to a log's own, which the check stats before the log (#405's review, item 3). */
export function logFolders(path: string): string[] {
  const parts = path
    .slice(LOG_ROOT.length + 1)
    .split('/')
    .slice(0, -1);
  return [LOG_ROOT, ...parts.map((_part, n) => `${LOG_ROOT}/${parts.slice(0, n + 1).join('/')}`)];
}

/**
 * Whether root may run `argv` to read a log: a path in `paths` (the source list the core resolved) that `rootLogs`
 * (the applet's own pattern of the logs root reads, anchored at both ends) matches, in one of the shapes above.
 */
export function isLogRead(argv: readonly string[], paths: ReadonlySet<string>, rootLogs: RegExp): boolean {
  const log = (path: string | undefined): boolean =>
    path !== undefined && paths.has(path) && rootLogs.test(path);
  const [program = '', ...args] = argv;
  if (program === 'tail')
    return (
      args.length === 4 &&
      args[0] === '-c' &&
      LOG_FROM_BYTE.test(args[1] ?? '') &&
      args[2] === '--' &&
      log(args[3])
    );
  if (program === 'timeout')
    return argv.length === LOG_FOLLOW.length + 1 && sameArgv(argv.slice(0, -1), LOG_FOLLOW) && log(argv.at(-1));
  if (program !== 'stat' || !sameArgv(args.slice(0, 3), ['-c', LOG_STAT_FORMAT, '--'])) return false;
  const files = args.slice(3);
  for (let n = 0; n < files.length;) {
    const end = files.findIndex((file, at) => at >= n && log(file));
    if (end === -1 || !sameArgv(files.slice(n, end + 1), [...logFolders(files[end]!), files[end]!])) return false;
    n = end + 1;
  }
  return files.length > 0;
}
