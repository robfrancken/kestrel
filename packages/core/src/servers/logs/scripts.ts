import { posix } from 'node:path';

import {
  DEPLOY_LOG_FOLLOW_MAX_SECONDS,
  DEPLOY_LOG_LINES_MAX,
  DEPLOY_LOG_READ_MAX_BYTES,
  suiteError,
  type DeployLogRead,
} from '@suite/contracts';
import type { SshExecResult } from '@suite/ssh';

import { checkMarker } from '#core/servers/frame';
import { shellQuote } from '#core/util/shell-quote';
import { framedLines } from '#core/servers/frame';
import { assign, libraryScript } from '../remote';
import { cleanLine, LOG_CUT_BYTES } from './lines';
import { isLogRead, LOG_STAT_FORMAT, logFolders } from './shapes';

// The log scripts' builders and parsers (deploy Phase 4 plan §3.2; shared core since monitor applet design §3, so every
// applet that reads a Server's logs reads them this way): pure functions from the sources and a window to the bash text
// that runs on the Server as the login (logs.sh after shellQuote'd assignments, the named builders
// `suite/no-shell-string` asks for), and from its output to what a window gets. Every argv root runs is checked
// against the shared shapes (shapes.ts) and the applet's own pattern of root's logs here, where it meets bash. The
// window's limits are deploy's logs' (its contract's), the first applet to read them. The check's verdict is the
// core's: a root source is
// read only when it is a regular file with one name, and every folder from /var/log down to it is root's and writable
// by root alone, or also by Ubuntu's `syslog` group (/var/log is 0775 root:syslog there), on a kernel that keeps
// others from hard-linking files they don't own. Then nobody but root (and rsyslogd, which can already read and forge
// those lines: the coordinator's accepted risk) can swap it for a link to /etc/shadow between the check and the read.
// A root login reads no app log: the app's user could point it at any file (#405's review, item 2).

/** The scripts' first line, so the applets' tests can tell them apart. */
export const LOGS_HEADER = '# server logs (read-only)';

/**
 * The safe-read check's reads, shared with the monitor applet's library (monitor.sh's root_check): the hard link
 * protection and root's `stat` of the sources, which parseCheck judges.
 */
export const SAFE_READ_CHECK = loadText('./check.sh');
const LIBRARY = [loadText('./logs.sh'), SAFE_READ_CHECK].join('\n');
/**
 * The mask (DEPLOY-14): an awk program that replaces each value of the app's `.env` in what it reads, run on the Server
 * so the values never leave it. Deploy's runner masks a deploy's output with it too.
 */
export const MASK_PROGRAM = loadText('./mask.awk');

function loadText(path: './logs.sh' | './check.sh' | './mask.awk'): string {
  // Bundled as text through Vite's `?raw`, like the deploy runner's stage.sh.
  const files = import.meta.glob<string>(['./logs.sh', './check.sh', './mask.awk'], {
    eager: true,
    query: '?raw',
    import: 'default',
  });
  const text = files[path];
  if (text === undefined) throw new Error(`${path} is missing from the bundle`);
  return text;
}

const APP_LOG = /^laravel(?:-\d{4}-\d{2}-\d{2})?\.log$/;
const STAT_LINE = /^(\/\S{1,1023}) (\S{1,64}) (\S{1,64}) ([0-7]{3,4}) (\d{1,10}) (\d{1,15}) ([a-z ]{1,32})$/;
const REGULAR: ReadonlySet<string> = new Set(['regular file', 'regular empty file']);
const GROUP_WRITE = 0o020;
const OTHERS_WRITE = 0o002;
/** The one group that may write a log folder: Ubuntu's /var/log is 0775 root:syslog. By name, never by number. */
const LOG_GROUP = 'syslog';
/** The check's output: a line per source and folder. */
export const CHECK_OUTPUT_MAX = 64 * 1024;
/** A read's output: the window, a little shorter for its masks, and its newlines. */
export const READ_OUTPUT_MAX = 2 * DEPLOY_LOG_READ_MAX_BYTES;

/**
 * A log the core reads on a Server, from a list it resolved itself, never a path a window sends. The `app` kind is the
 * app's Laravel log, read as the login: `path` names laravel.log, and the check reads the newest of it and the daily
 * files in its folder. Every other kind is one file, read as root when `root` is set.
 */
export interface LogSource<Reason extends string = string> {
  id: string;
  kind: string;
  path: string;
  root: boolean;
  /** Why the applet knows it can't be read, whatever the Server holds; null leaves it to the check. */
  reason: Reason | null;
}

/** What the check finds that keeps a source from being read. */
export type LogUnavailableReason = 'missing' | 'sudoRequired' | 'unsafeLogPath';

/** A source as the check found it: whether it can be read now, why not, and its size in bytes. */
export type CheckedSource<Source extends LogSource = LogSource> = Omit<Source, 'reason'> & {
  available: boolean;
  reason: Source['reason'] | LogUnavailableReason;
  size: number;
};

/**
 * Bytes `start` to `start + bytes` of the file; with `skip`, the window began one byte early, inside a line; with
 * `early`, it stops before the file's end, and leaves out a last line it ends inside of.
 */
export interface ReadWindow {
  start: number;
  bytes: number;
  skip: boolean;
  early: boolean;
}

/**
 * The window that ends at `before` (absent, or past the file's end: at its end): at most `maxBytes` (fewer only when a
 * read was cut, server.ts readSource), read from one byte before them, so a line the window cuts in half is left out
 * and one that starts on its first byte is kept (the byte before it is its newline). A window sends whole lines only,
 * so a `before` inside a line shows none of it (#405's review, item 1); a last line still being written at the file's
 * end shows as it is.
 */
export function readWindow(
  size: number,
  before: number | undefined,
  maxBytes = DEPLOY_LOG_READ_MAX_BYTES,
): ReadWindow {
  const end = Math.min(before ?? size, size);
  const first = Math.max(0, end - maxBytes);
  const early = end < size;
  return first === 0
    ? { start: 0, bytes: end, skip: false, early }
    : { start: first - 1, bytes: end - first + 1, skip: true, early };
}

const list = (name: string, values: readonly string[]): string =>
  `${name}=(${values.map((value) => shellQuote(value)).join(' ')})`;

function integer(name: string, value: number): string {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`${name} must be a whole number`);
  return `${name}=${value}`;
}

function script(marker: string, assignments: string[], call: string): string {
  checkMarker(marker, 'A log script’s marker');
  return libraryScript(LOGS_HEADER, [assign('LOGS_MARKER', marker), ...assignments], LIBRARY, call);
}

/** `argv` for `source`: root's only in one of the allowed shapes, of its own path, which `rootLogs` matches. */
function argvFor(
  source: Pick<LogSource, 'id' | 'path' | 'root'>,
  argv: string[],
  rootLogs: RegExp,
): string[] {
  if (source.root && !isLogRead(argv, new Set([source.path]), rootLogs))
    throw new Error(`Root reads ${source.id}’s log only in the shapes servers/logs/shapes.ts allows`);
  return argv;
}

/** What the read and follow scripts share: who reads, the cut, and the mask with the app's `.env`. */
const reading = (source: CheckedSource, envFile: string): string[] => [
  `LOGS_ROOT=${source.root ? 1 : 0}`,
  integer('LOGS_CUT', LOG_CUT_BYTES),
  assign('LOGS_ENV', envFile),
  assign('LOGS_MASK_PROGRAM', MASK_PROGRAM),
];

/**
 * The check: whether the login is root, the app's newest log in its folder, then root's sources, each after every
 * folder from /var/log down to it, stat'ed through one argv, and whether the kernel protects hard links.
 */
export function checkScript({
  marker,
  sources,
  rootLogs,
}: {
  marker: string;
  sources: readonly LogSource[];
  rootLogs: RegExp;
}): string {
  const app = sources.find((source) => source.kind === 'app');
  const rooted = sources.filter((source) => source.root && source.reason === null);
  const files = rooted.flatMap((source) => [...logFolders(source.path), source.path]);
  const stat = files.length === 0 ? [] : ['stat', '-c', LOG_STAT_FORMAT, '--', ...files];
  if (stat.length > 0 && !isLogRead(stat, new Set(rooted.map((source) => source.path)), rootLogs))
    throw new Error('Root stats only the source list’s logs, in the shape servers/logs/shapes.ts allows');
  return script(
    marker,
    [assign('LOGS_APP_DIR', app ? posix.dirname(app.path) : ''), list('LOGS_STAT', stat)],
    'logs_check',
  );
}

interface Stat {
  user: string;
  group: string;
  mode: number;
  links: number;
  size: number;
  type: string;
}

/** A folder a root read may pass through: root's, never others' to write, and the group's only for `syslog`. */
const safeFolder = (folder: Stat): boolean =>
  folder.type === 'directory' &&
  folder.user === 'root' &&
  (folder.mode & OTHERS_WRITE) === 0 &&
  ((folder.mode & GROUP_WRITE) === 0 || folder.group === LOG_GROUP);

/** The check's verdict on each source, from its framed output (lines with another marker are never read). */
export function parseCheck<Source extends LogSource>(
  output: string,
  marker: string,
  sources: readonly Source[],
): CheckedSource<Source>[] {
  let app: { name: string; size: number } | null = null;
  let root: boolean | null = null;
  let rootLogin = false;
  let hardlinks = false;
  const stats = new Map<string, Stat>();
  for (const [key, ...fields] of framedLines(output, marker)) {
    if (key === 'app') {
      const [name = '', size = ''] = fields;
      if (APP_LOG.test(name) && /^\d{1,15}$/.test(size)) app = { name, size: Number(size) };
    } else if (key === 'root') root = fields[0] === '1';
    else if (key === 'rootLogin') rootLogin = true;
    else if (key === 'hardlinks') hardlinks = fields[0] === '1';
    else if (key === 'stat') {
      const found = STAT_LINE.exec(fields.join('\x1f'));
      if (found)
        stats.set(found[1]!, {
          user: found[2]!,
          group: found[3]!,
          mode: Number.parseInt(found[4]!, 8),
          links: Number(found[5]),
          size: Number(found[6]),
          type: found[7]!,
        });
    }
  }
  return sources.map((source): CheckedSource<Source> => {
    const unavailable = (reason: Source['reason'] | LogUnavailableReason): CheckedSource<Source> => ({
      ...source,
      available: false,
      reason,
      size: 0,
    });
    if (source.reason !== null) return unavailable(source.reason);
    if (!source.root && rootLogin) return unavailable('unsafeLogPath');
    if (!source.root)
      return app === null
        ? unavailable('missing')
        : {
            ...source,
            path: `${posix.dirname(source.path)}/${app.name}`,
            available: true,
            reason: null,
            size: app.size,
          };
    if (root !== true) return unavailable('sudoRequired');
    for (const path of logFolders(source.path)) {
      const folder = stats.get(path);
      if (folder === undefined) return unavailable('missing');
      if (!safeFolder(folder)) return unavailable('unsafeLogPath');
    }
    const file = stats.get(source.path);
    if (file === undefined) return unavailable('missing');
    if (!REGULAR.has(file.type) || file.links !== 1 || !hardlinks) return unavailable('unsafeLogPath');
    return { ...source, available: true, reason: null, size: file.size };
  });
}

/** A window of `source` as the login reads it: root's tail of it, or the login's own, into the window, cut and mask. */
export function readScript(input: {
  marker: string;
  source: CheckedSource;
  window: ReadWindow;
  envFile: string;
  rootLogs: RegExp;
}): string {
  const { marker, source, window, envFile, rootLogs } = input;
  const read = argvFor(source, ['tail', '-c', `+${window.start + 1}`, '--', source.path], rootLogs);
  return script(
    marker,
    [
      ...reading(source, envFile),
      list('LOGS_READ', read),
      integer('LOGS_BYTES', window.bytes),
      `LOGS_SKIP=${window.skip ? 1 : 0}`,
      `LOGS_EARLY=${window.early ? 1 : 0}`,
      integer('LOGS_LINES', DEPLOY_LOG_LINES_MAX),
    ],
    'logs_read',
  );
}

/** deploy.logs.read's answer from the read script's output: TOOL_FAILED, naming no output, when the tail failed. */
export function parseRead(result: SshExecResult, marker: string, window: ReadWindow): DeployLogRead {
  const fields = new Map(framedLines(result.stderr, marker).map(([key = '', value = '']) => [key, value]));
  const status = fields.get('status');
  // 141: the tail stopped by SIGPIPE once the window had its bytes.
  if (result.code !== 0 || (status !== '0' && status !== '141'))
    throw suiteError('TOOL_FAILED', 'Could not read the log on the server.');
  const dropped = Number(fields.get('from') ?? '0');
  const from = Math.min(
    window.start + (Number.isSafeInteger(dropped) && dropped >= 0 ? dropped : 0),
    window.start + window.bytes,
  );
  const lines = result.stdout.split('\n');
  if (lines.at(-1) === '') lines.pop();
  return { lines: lines.slice(-DEPLOY_LOG_LINES_MAX).map(cleanLine), from, atStart: from === 0 };
}

/** A follow of `source` from its end, for DEPLOY_LOG_FOLLOW_MAX_SECONDS at most, cut and masked as the login. */
export function followScript(input: {
  marker: string;
  source: CheckedSource;
  envFile: string;
  rootLogs: RegExp;
}): string {
  const { marker, source, envFile, rootLogs } = input;
  const follow = argvFor(
    source,
    ['timeout', String(DEPLOY_LOG_FOLLOW_MAX_SECONDS), 'tail', '-n', '0', '-F', '--', source.path],
    rootLogs,
  );
  return script(marker, [...reading(source, envFile), list('LOGS_FOLLOW', follow)], 'logs_follow');
}
