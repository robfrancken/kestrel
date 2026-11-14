import { PassThrough } from 'node:stream';

import { brand } from '@suite/brand';
import {
  DEPLOY_LOG_EVENT_LINES_MAX,
  DEPLOY_LOG_FOLLOW_BYTES_PER_SECOND,
  DEPLOY_LOG_FOLLOW_MAX_SECONDS,
  DEPLOY_LOG_LINE_MAX_BYTES,
  DEPLOY_LOG_READ_MAX_BYTES,
  type DeployLogLine,
} from '@suite/contracts';
import type { SshProcess, SshSession } from '@suite/ssh';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DEPLOY_ROOT_LOGS } from '#core/applets/deploy/changes/script';
import { isLogRead as isServerLogRead, LOG_STAT_FORMAT } from '#core/servers/logs/shapes';
import { createLogFollows } from '#core/applets/deploy/logs/follow';
import { cleanLine, lineTime } from '#core/servers/logs/lines';
import {
  checkScript,
  followScript,
  LOGS_HEADER,
  parseCheck,
  parseRead,
  readScript,
  readWindow,
  type CheckedSource,
} from '#core/servers/logs/scripts';
import { readSource } from '#core/servers/logs/server';
import { logSources } from '#core/applets/deploy/logs/sources';

/** Root's reads of deploy's own logs: the shared shapes, of the paths deploy's pattern allows. */
const isLogRead = (argv: readonly string[], paths: ReadonlySet<string>): boolean =>
  isServerLogRead(argv, paths, DEPLOY_ROOT_LOGS);

// Deploy Phase 4 plan §3.2 (DEPLOY-39), review focus 2 and 3: a Server's logs read from a fixed list of sources, never
// a path a window sends; root's only through three argv shapes, and only a regular file in a folder only root can
// write; every line masked on the Server and redacted again here, cut at 4 KiB and stripped of control characters;
// follows capped per second, bounded in time and cleaned up.

const exe = brand.executableName;
const MARKER = 'a'.repeat(32);

const target = (
  settings: Record<string, unknown> = {},
  recipe: Record<string, unknown> = {},
): Parameters<typeof logSources>[0] =>
  ({
    settings: {
      path: '/var/www/shop',
      site: { domains: ['shop.example.com'], tls: 'none' },
      workers: [
        { name: 'queue', command: 'php artisan queue:work', processes: 1 },
        { name: 'mail', command: 'php artisan queue:work --queue=mail', processes: 1 },
      ],
      ...settings,
    },
    recipe: { strategy: 'releases', php: '8.3', ...recipe },
  }) as never;

const NGINX = `/var/log/nginx/${exe}-var-www-shop`;
const WORKERS = `/var/log/${exe}/var-www-shop`;

describe('the source list', () => {
  it('names the app’s, nginx’s, PHP-FPM’s and each worker’s log from the environment, never from a window', () => {
    expect(logSources(target())).toEqual([
      {
        id: 'app',
        kind: 'app',
        path: '/var/www/shop/current/storage/logs/laravel.log',
        root: false,
        reason: null,
      },
      { id: 'nginxAccess', kind: 'nginxAccess', path: `${NGINX}.access.log`, root: true, reason: null },
      { id: 'nginxError', kind: 'nginxError', path: `${NGINX}.error.log`, root: true, reason: null },
      { id: 'phpFpm', kind: 'phpFpm', path: '/var/log/php8.3-fpm.log', root: true, reason: null },
      { id: 'worker:queue', kind: 'worker', path: `${WORKERS}/queue.log`, root: true, reason: null },
      { id: 'worker:mail', kind: 'worker', path: `${WORKERS}/mail.log`, root: true, reason: null },
    ]);
  });

  it('uses the site’s own PHP first, and says noSite and noPhp without them', () => {
    expect(
      logSources(target({ site: { domains: ['a.example.com'], tls: 'none', php: '8.4' } }))[3],
    ).toMatchObject({
      path: '/var/log/php8.4-fpm.log',
    });
    const bare = logSources(target({ site: undefined, workers: [] }, { php: null }));
    expect(bare.map((source) => [source.id, source.reason])).toEqual([
      ['app', null],
      ['nginxAccess', 'noSite'],
      ['nginxError', 'noSite'],
      ['phpFpm', 'noPhp'],
    ]);
  });

  it('reads the script strategy’s app log from its checkout', () => {
    expect(logSources(target({}, { strategy: 'script' }))[0]?.path).toBe(
      '/var/www/shop/storage/logs/laravel.log',
    );
  });
});

describe('the argv root may run (changes/script.ts)', () => {
  const access = `${NGINX}.access.log`;
  const listed = new Set([access, '/var/log/php8.3-fpm.log', `${WORKERS}/queue.log`]);

  it('allows stat, tail -c +N and a timed tail -F of a listed source, and nothing else', () => {
    // stat takes each source after every folder from /var/log down to it (#405's review, item 3).
    expect(
      isLogRead(['stat', '-c', LOG_STAT_FORMAT, '--', '/var/log', '/var/log/nginx', access], listed),
    ).toBe(true);
    expect(
      isLogRead(
        [
          'stat',
          '-c',
          LOG_STAT_FORMAT,
          '--',
          '/var/log',
          '/var/log/nginx',
          access,
          '/var/log',
          `/var/log/${exe}`,
          WORKERS,
          `${WORKERS}/queue.log`,
          '/var/log',
          '/var/log/php8.3-fpm.log',
        ],
        listed,
      ),
    ).toBe(true);
    expect(isLogRead(['tail', '-c', '+1', '--', access], listed)).toBe(true);
    expect(isLogRead(['tail', '-c', '+262145', '--', '/var/log/php8.3-fpm.log'], listed)).toBe(true);
    expect(
      isLogRead(
        ['timeout', String(DEPLOY_LOG_FOLLOW_MAX_SECONDS), 'tail', '-n', '0', '-F', '--', access],
        listed,
      ),
    ).toBe(true);
  });

  it.each([
    ['a path the source list doesn’t hold', ['tail', '-c', '+1', '--', `${NGINX}.error.log`]],
    ['a listed path outside the log folders', ['tail', '-c', '+1', '--', '/etc/shadow']],
    ['a path with ..', ['tail', '-c', '+1', '--', '/var/log/nginx/../../etc/shadow']],
    ['tail without +', ['tail', '-c', '1', '--', access]],
    ['tail of a fraction', ['tail', '-c', '+1.5', '--', access]],
    ['tail from byte 0', ['tail', '-c', '+0', '--', access]],
    ['tail of two files', ['tail', '-c', '+1', '--', access, access]],
    ['tail with -f', ['timeout', '1800', 'tail', '-n', '0', '-f', '--', access]],
    ['a longer follow', ['timeout', '3600', 'tail', '-n', '0', '-F', '--', access]],
    ['a follow from older lines', ['timeout', '1800', 'tail', '-n', '10', '-F', '--', access]],
    ['stat through links', ['stat', '-L', '-c', LOG_STAT_FORMAT, '--', '/var/log', '/var/log/nginx', access]],
    ['stat of the file’s own folder only', ['stat', '-c', LOG_STAT_FORMAT, '--', '/var/log/nginx', access]],
    ['stat skipping a folder', ['stat', '-c', LOG_STAT_FORMAT, '--', '/var/log', access]],
    ['stat of another folder', ['stat', '-c', LOG_STAT_FORMAT, '--', '/var/log', '/etc', access]],
    ['stat of folders alone', ['stat', '-c', LOG_STAT_FORMAT, '--', '/var/log', '/var/log/nginx']],
    ['stat in another format', ['stat', '-c', '%n', '--', '/var/log', '/var/log/nginx', access]],
    ['another program', ['cat', '--', access]],
  ])('refuses %s', (_what, argv) => {
    expect(isLogRead(argv, new Set([...listed, '/etc/shadow', '/var/log/nginx/../../etc/shadow']))).toBe(
      false,
    );
  });
});

const sources = logSources(target());
const ENV = '/var/www/shop/shared/.env';
const ok = (
  path: string,
  user: string,
  mode: string,
  size: number,
  type: string,
  group = 'root',
  links = 1,
) => `\x1e${MARKER}\x1fstat\x1f${path} ${user} ${group} ${mode} ${links} ${size} ${type}\n`;
const framed = (...fields: string[]) => `\x1e${MARKER}\x1f${fields.join('\x1f')}\n`;

describe('the check', () => {
  it('stats every root source and its folder through one allow-listed argv, under sudo -n only', () => {
    const script = checkScript({ marker: MARKER, sources, rootLogs: DEPLOY_ROOT_LOGS });
    expect(script.startsWith(LOGS_HEADER)).toBe(true);
    const chain = (...folders: string[]) => ['/var/log', ...folders].map((folder) => `'${folder}'`).join(' ');
    expect(script).toContain(
      `LOGS_STAT=('stat' '-c' '${LOG_STAT_FORMAT}' '--' ${chain('/var/log/nginx')} '${NGINX}.access.log' ` +
        `${chain('/var/log/nginx')} '${NGINX}.error.log' ${chain()} '/var/log/php8.3-fpm.log' ` +
        `${chain(`/var/log/${exe}`, WORKERS)} '${WORKERS}/queue.log' ${chain(`/var/log/${exe}`, WORKERS)} ` +
        `'${WORKERS}/mail.log')`,
    );
    // The login reads whether the kernel keeps others from hard-linking files they don't own.
    expect(script).toContain('/proc/sys/fs/protected_hardlinks');
    expect(script).toContain("LOGS_APP_DIR='/var/www/shop/current/storage/logs'");
    expect(script.trimEnd().endsWith('logs_check')).toBe(true);
    // The only sudo is the library's `sudo -n`, and it runs only the core's argv: never awk, cut or a shell.
    const code = script.split('\n').filter((line) => !line.trim().startsWith('#'));
    expect(code.filter((line) => /\bsudo\b/.test(line)).map((line) => line.trim())).toEqual([
      'command -v sudo >/dev/null 2>&1 || return 1',
      'timeout 5 sudo -n true </dev/null >/dev/null 2>&1 || return 1',
      'LOGS_AS=(sudo -n --)',
    ]);
    const runs = code.filter((line) => line.includes('LOGS_AS[@]'));
    expect(runs).toHaveLength(3);
    for (const line of runs)
      expect(line).toMatch(/\$\{LOGS_AS\[@\]\+"\$\{LOGS_AS\[@\]\}"\} "\$\{LOGS_(?:STAT|READ|FOLLOW)\[@\]\}"/);
  });

  it('reads a regular file linked once, in folders from /var/log down that only root (or Ubuntu’s syslog group) can write', () => {
    const output = [
      framed('app', 'laravel-2026-10-28.log', '512'),
      framed('root', '1'),
      framed('hardlinks', '1'),
      // Ubuntu's /var/log is 0775 root:syslog.
      ok('/var/log', 'root', '775', 4096, 'directory', 'syslog'),
      ok('/var/log/nginx', 'root', '755', 4096, 'directory', 'adm'),
      ok(`${NGINX}.access.log`, 'www-data', '640', 2048, 'regular file', 'adm'),
      ok(`${NGINX}.error.log`, 'root', '777', 11, 'symbolic link'),
      // A second name for the file: a hard link someone made to another one.
      ok('/var/log/php8.3-fpm.log', 'root', '600', 0, 'regular empty file', 'root', 2),
      ok(`/var/log/${exe}`, 'root', '755', 4096, 'directory'),
      ok(WORKERS, 'deploy', '750', 4096, 'directory'),
      ok(`${WORKERS}/queue.log`, 'root', '640', 10, 'regular file'),
      // Another marker: a login banner or a profile's echo, never read.
      `\x1e${'b'.repeat(32)}\x1fstat\x1f${WORKERS} root 750 4096 directory\n`,
    ].join('');
    expect(
      parseCheck(output, MARKER, sources).map(({ id, path, available, reason, size }) => [
        id,
        path,
        available,
        reason,
        size,
      ]),
    ).toEqual([
      ['app', '/var/www/shop/current/storage/logs/laravel-2026-10-28.log', true, null, 512],
      ['nginxAccess', `${NGINX}.access.log`, true, null, 2048],
      ['nginxError', `${NGINX}.error.log`, false, 'unsafeLogPath', 0],
      ['phpFpm', '/var/log/php8.3-fpm.log', false, 'unsafeLogPath', 0],
      ['worker:queue', `${WORKERS}/queue.log`, false, 'unsafeLogPath', 0],
      ['worker:mail', `${WORKERS}/mail.log`, false, 'unsafeLogPath', 0],
    ]);
  });

  it.each([
    ['a folder above group-writable for a group other than syslog', 'root', '775', 'adm', '1'],
    ['a folder above that others can write', 'root', '777', 'syslog', '1'],
    ['a folder above that isn’t root’s', 'syslog', '755', 'root', '1'],
    ['a kernel that lets anyone hard-link a file', 'root', '755', 'root', '0'],
  ])('refuses %s', (_what, user, mode, group, hardlinks) => {
    const output = [
      framed('root', '1'),
      framed('hardlinks', hardlinks),
      ok('/var/log', user, mode, 4096, 'directory', group),
      ok('/var/log/nginx', 'root', '755', 4096, 'directory'),
      ok(`${NGINX}.access.log`, 'www-data', '640', 2048, 'regular file'),
    ].join('');
    expect(parseCheck(output, MARKER, sources).find((s) => s.id === 'nginxAccess')).toMatchObject({
      available: false,
      reason: 'unsafeLogPath',
    });
  });

  it('marks the app log unsafeLogPath for a root login, which would read through a link the app’s user made', () => {
    const output = framed('rootLogin') + framed('root', '1') + framed('hardlinks', '1');
    expect(parseCheck(output, MARKER, sources)[0]).toMatchObject({
      id: 'app',
      available: false,
      reason: 'unsafeLogPath',
    });
  });

  it('says missing for a file or folder that isn’t there, and sudoRequired for root’s without sudo', () => {
    const root = [
      framed('root', '1'),
      framed('hardlinks', '1'),
      ok('/var/log', 'root', '755', 4096, 'directory'),
      ok('/var/log/nginx', 'root', '750', 4096, 'directory'),
    ].join('');
    expect(parseCheck(root, MARKER, sources).map((s) => s.reason)).toEqual([
      'missing',
      'missing',
      'missing',
      'missing',
      'missing',
      'missing',
    ]);
    const none = framed('app', 'laravel.log', '12') + framed('root', '0');
    expect(parseCheck(none, MARKER, sources).map((s) => [s.id, s.available, s.reason])).toEqual([
      ['app', true, null],
      ['nginxAccess', false, 'sudoRequired'],
      ['nginxError', false, 'sudoRequired'],
      ['phpFpm', false, 'sudoRequired'],
      ['worker:queue', false, 'sudoRequired'],
      ['worker:mail', false, 'sudoRequired'],
    ]);
  });

  it('takes only a laravel log name for the app, and keeps noSite and noPhp', () => {
    const bare = logSources(target({ site: undefined, workers: [] }, { php: null }));
    const checked = parseCheck(framed('app', '../../../etc/passwd', '99'), MARKER, bare);
    expect(checked.map((s) => [s.id, s.available, s.reason])).toEqual([
      ['app', false, 'missing'],
      ['nginxAccess', false, 'noSite'],
      ['nginxError', false, 'noSite'],
      ['phpFpm', false, 'noPhp'],
    ]);
    expect(checkScript({ marker: MARKER, sources: bare, rootLogs: DEPLOY_ROOT_LOGS })).toContain(
      'LOGS_STAT=()',
    );
  });
});

const checkedSource = (id: string, size: number) => {
  const found = parseCheck(
    [
      framed('app', 'laravel.log', String(size)),
      framed('root', '1'),
      framed('hardlinks', '1'),
      ok('/var/log', 'root', '755', 4096, 'directory'),
      ok('/var/log/nginx', 'root', '750', 4096, 'directory'),
      ok(`${NGINX}.access.log`, 'www-data', '640', size, 'regular file'),
    ].join(''),
    MARKER,
    sources,
  ).find((s) => s.id === id);
  if (!found) throw new Error(id);
  return found;
};

describe('a read', () => {
  it('is the last 256 KiB, from one byte before so a line cut in half is left out', () => {
    expect(readWindow(100, undefined)).toEqual({ start: 0, bytes: 100, skip: false, early: false });
    expect(readWindow(1_000_000, undefined)).toEqual({
      start: 1_000_000 - 262_144 - 1,
      bytes: 262_145,
      skip: true,
      early: false,
    });
    // One that stops before the end leaves out a last line it ends inside of (#405's review, item 1).
    expect(readWindow(1_000_000, 300_000)).toEqual({
      start: 300_000 - 262_144 - 1,
      bytes: 262_145,
      skip: true,
      early: true,
    });
    expect(readWindow(100, 50)).toEqual({ start: 0, bytes: 50, skip: false, early: true });
    expect(readWindow(100, 5_000)).toEqual({ start: 0, bytes: 100, skip: false, early: false });
    expect(readWindow(0, undefined)).toEqual({ start: 0, bytes: 0, skip: false, early: false });
  });

  it('runs root’s tail as the core’s argv, then the cut and the mask in the login’s shell', () => {
    const source = checkedSource('nginxAccess', 1_000_000);
    const script = readScript({
      marker: MARKER,
      source,
      window: readWindow(source.size, undefined),
      envFile: ENV,
      rootLogs: DEPLOY_ROOT_LOGS,
    });
    expect(script).toContain(`LOGS_READ=('tail' '-c' '+737856' '--' '${NGINX}.access.log')`);
    expect(script).toContain('LOGS_ROOT=1');
    expect(script).toContain('LOGS_BYTES=262145');
    expect(script).toContain('LOGS_SKIP=1');
    expect(script).toContain('LOGS_EARLY=0');
    expect(script).toContain(`LOGS_ENV='${ENV}'`);
    expect(script.trimEnd().endsWith('logs_read')).toBe(true);
    const app = readScript({
      marker: MARKER,
      source: checkedSource('app', 10),
      window: readWindow(10, undefined),
      envFile: ENV,
      rootLogs: DEPLOY_ROOT_LOGS,
    });
    expect(app).toContain('LOGS_ROOT=0');
    expect(app).toContain(
      "LOGS_READ=('tail' '-c' '+1' '--' '/var/www/shop/current/storage/logs/laravel.log')",
    );
  });

  it('refuses to build a root read of a path the source list doesn’t hold', () => {
    const source = { ...checkedSource('nginxAccess', 100), path: '/etc/shadow' };
    expect(() =>
      readScript({
        marker: MARKER,
        source,
        window: readWindow(100, undefined),
        envFile: ENV,
        rootLogs: DEPLOY_ROOT_LOGS,
      }),
    ).toThrow();
  });

  it('answers the lines, where the first starts, and whether it is the file’s start', () => {
    const window = readWindow(1_000_000, undefined);
    const read = parseRead(
      {
        stdout: '[2026-10-28 10:00:00] production.INFO: one\n\x1b[31mred\x1b[0m\n',
        stderr: `noise\n${framed('from', '17')}${framed('status', '141')}`,
        code: 0,
      },
      MARKER,
      window,
    );
    expect(read).toEqual({
      lines: [
        { text: '[2026-10-28 10:00:00] production.INFO: one', cut: false, at: '2026-10-28T10:00:00.000Z' },
        { text: 'red', cut: false, at: null },
      ],
      from: window.start + 17,
      atStart: false,
    });
    expect(
      parseRead(
        { stdout: '', stderr: framed('from', '0') + framed('status', '0'), code: 0 },
        MARKER,
        readWindow(0, undefined),
      ),
    ).toEqual({
      lines: [],
      from: 0,
      atStart: true,
    });
  });

  it('fails without naming the server’s output when tail, or sudo, failed', () => {
    const failed = { stdout: 'x\n', stderr: framed('status', '1'), code: 0 };
    expect(() => parseRead(failed, MARKER, readWindow(10, undefined))).toThrow(/Could not read the log/);
    expect(() =>
      parseRead(
        { stdout: '', stderr: framed('status', 'noroot'), code: 0 },
        MARKER,
        readWindow(10, undefined),
      ),
    ).toThrow(/Could not read the log/);
  });
});

describe('a follow script', () => {
  it('runs a timed tail -F of the source as root’s argv, and the mask as the login', () => {
    const script = followScript({
      marker: MARKER,
      source: checkedSource('nginxAccess', 10),
      envFile: ENV,
      rootLogs: DEPLOY_ROOT_LOGS,
    });
    expect(script).toContain(
      `LOGS_FOLLOW=('timeout' '1800' 'tail' '-n' '0' '-F' '--' '${NGINX}.access.log')`,
    );
    expect(script.trimEnd().endsWith('logs_follow')).toBe(true);
  });
});

describe('a line', () => {
  it('loses control characters but tab, and ANSI escapes whole', () => {
    expect(cleanLine('\x1b[1;31mERROR\x1b[0m\tdone\r\x07\x00\x9b2J\x1b]0;title\x07end').text).toBe(
      'ERROR\tdone0;titleend',
    );
  });

  it('loses bidi and invisible formatting characters, which could make a line read as another', () => {
    expect(cleanLine('a\u202ab\u202ec\u2066d\u2069e\u200ef\u200fg\u061ch\u2028i\u2029j').text).toBe(
      'abcdefghij',
    );
  });

  it('cuts the raw line before stripping and redacting it, so nothing past its first 4 KiB shows', () => {
    // The Server masks a .env value only whole, within its first 8 KiB: what shows must start within 4 KiB.
    const line = cleanLine(`${'\x1b[0m'.repeat(1000)}${'x'.repeat(200)}AFTER`);
    expect(line.cut).toBe(true);
    expect(line.text).not.toContain('AFTER');
    // Redaction can lengthen a line (`password=x` grows), never past 4 KiB.
    const grown = cleanLine(' password=x'.repeat(370));
    expect(Buffer.byteLength(grown.text)).toBeLessThanOrEqual(DEPLOY_LOG_LINE_MAX_BYTES);
  });

  it('redacts secret shapes the Server’s mask didn’t know', () => {
    const text = cleanLine('auth: Bearer abcdef0123456789abcdef password=hunter2-hunter2 ok').text;
    expect(text).not.toContain('abcdef0123456789abcdef');
    expect(text).not.toContain('hunter2-hunter2');
    expect(text).toContain('ok');
  });

  it('is cut at 4 KiB on a whole character, with …', () => {
    const line = cleanLine(`${'é'.repeat(3000)}`);
    expect(line.cut).toBe(true);
    expect(Buffer.byteLength(line.text)).toBeLessThanOrEqual(DEPLOY_LOG_LINE_MAX_BYTES);
    expect(line.text.endsWith('é…')).toBe(true);
    expect(cleanLine('x'.repeat(DEPLOY_LOG_LINE_MAX_BYTES))).toMatchObject({ cut: false });
  });

  it.each([
    ['[2026-10-28 09:15:02] production.ERROR: boom', '2026-10-28T09:15:02.000Z'],
    ['[2026-10-28T09:15:02.123456+02:00] local.INFO: hi', '2026-10-28T07:15:02.123Z'],
    ['203.0.113.7 - - [28/Oct/2026:09:15:02 +0100] "GET / HTTP/1.1" 200', '2026-10-28T08:15:02.000Z'],
    ['2026/10/28 09:15:02 [error] 812#812: *1 upstream timed out', '2026-10-28T09:15:02.000Z'],
    ['[28-Oct-2026 09:15:02] WARNING: [pool www] server reached pm.max_children', '2026-10-28T09:15:02.000Z'],
    ['  2026-10-28 09:15:02 App\\Jobs\\SendReceipt ....... RUNNING', '2026-10-28T09:15:02.000Z'],
  ])('knows the time of %s', (text, at) => {
    expect(lineTime(text)).toBe(at);
  });

  it.each([
    'no time here',
    '[2026-13-45 99:99:99] nonsense',
    'order 2026-10-28 09:15:02 far along the line'.padStart(200, ' '),
  ])('has no time for %s', (text) => {
    expect(lineTime(text)).toBeNull();
  });
});

/** A follow's process on the Server: output we write, and whether the core ended its stdin and killed it. */
function fakeProcess() {
  const stdout = new PassThrough();
  const stdin = new PassThrough();
  let resolve!: (value: { code: number | null; signal: string | null }) => void;
  const exited = new Promise<{ code: number | null; signal: string | null }>((done) => (resolve = done));
  // As a channel does: its output ends with the command.
  const exit = (value: { code: number | null; signal: string | null }) => {
    stdout.end();
    resolve(value);
  };
  let killed = false;
  const state = {
    get killed() {
      return killed;
    },
    get stdinEnded() {
      return stdin.writableEnded;
    },
  };
  const process: SshProcess = {
    stdin,
    stdout,
    stderr: new PassThrough(),
    exited,
    kill: () => {
      killed = true;
      exit({ code: null, signal: 'KILL' });
    },
  };
  return { process, stdout, state, exit };
}

describe('follows', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const setup = () => {
    vi.useFakeTimers();
    const sent: Array<{
      origin: string;
      payload: { followId: string; lines: DeployLogLine[]; dropped: number; ended: string | null };
    }> = [];
    const closed: string[] = [];
    const follows = createLogFollows({
      events: {
        toOrigin: (origin, _event, payload) => sent.push({ origin: origin.id, payload: payload as never }),
      },
      now: () => Date.now(),
    });
    const start = (originId: string, followId: string) => {
      const fake = fakeProcess();
      follows.start({ id: originId, windowId: originId }, followId, fake.process, () => {
        closed.push(followId);
        return Promise.resolve();
      });
      return fake;
    };
    return { sent, closed, follows, start };
  };

  it('sends cleaned lines to the window that follows, batched', async () => {
    const { sent, start } = setup();
    const fake = start('w1', 'f1');
    fake.stdout.write('one\n\x1b[31mtwo\x1b[0m\nthr');
    fake.stdout.write('ee\n');
    await vi.advanceTimersByTimeAsync(150);
    expect(sent).toEqual([
      {
        origin: 'w1',
        payload: {
          followId: 'f1',
          lines: [
            { text: 'one', cut: false, at: null },
            { text: 'two', cut: false, at: null },
            { text: 'three', cut: false, at: null },
          ],
          dropped: 0,
          ended: null,
        },
      },
    ]);
  });

  it('sends at most 64 KiB a second, and counts the lines it drops past that', async () => {
    const { sent, start } = setup();
    const fake = start('w1', 'f1');
    const line = 'x'.repeat(1023);
    const perSecond = DEPLOY_LOG_FOLLOW_BYTES_PER_SECOND / 1024;
    fake.stdout.write(`${line}\n`.repeat(perSecond + 36));
    await vi.advanceTimersByTimeAsync(1000);
    const first = sent.flatMap((s) => s.payload.lines).length;
    expect(first).toBe(perSecond);
    expect(sent.reduce((n, s) => n + s.payload.dropped, 0)).toBe(36);
    expect(sent.every((s) => s.payload.lines.length <= DEPLOY_LOG_EVENT_LINES_MAX)).toBe(true);
    fake.stdout.write(`${line}\n`);
    await vi.advanceTimersByTimeAsync(150);
    expect(sent.flatMap((s) => s.payload.lines).length).toBe(perSecond + 1);
  });

  it('keeps at most 500 lines waiting, dropping the rest', async () => {
    const { sent, start } = setup();
    const fake = start('w1', 'f1');
    fake.stdout.write('a\n'.repeat(DEPLOY_LOG_EVENT_LINES_MAX + 20));
    await vi.advanceTimersByTimeAsync(150);
    expect(sent[0]?.payload.lines).toHaveLength(DEPLOY_LOG_EVENT_LINES_MAX);
    expect(sent[0]?.payload.dropped).toBe(20);
  });

  it('cuts a line that never ends, keeping only what fits', async () => {
    const { sent, start } = setup();
    const fake = start('w1', 'f1');
    for (let n = 0; n < 64; n++) fake.stdout.write('y'.repeat(64 * 1024));
    fake.stdout.write('\nnext\n');
    await vi.advanceTimersByTimeAsync(150);
    const lines = sent.flatMap((s) => s.payload.lines);
    expect(lines[0]).toMatchObject({ cut: true });
    expect(Buffer.byteLength(lines[0]!.text)).toBeLessThanOrEqual(DEPLOY_LOG_LINE_MAX_BYTES);
    expect(lines.at(-1)).toMatchObject({ text: 'next' });
  });

  it('ends after 30 minutes with timeout, ending stdin, killing the process and closing its session', async () => {
    const { sent, closed, follows, start } = setup();
    const fake = start('w1', 'f1');
    await vi.advanceTimersByTimeAsync(DEPLOY_LOG_FOLLOW_MAX_SECONDS * 1000);
    expect(sent.at(-1)?.payload).toEqual({ followId: 'f1', lines: [], dropped: 0, ended: 'timeout' });
    expect(fake.state).toEqual({ killed: true, stdinEnded: true });
    expect(closed).toEqual(['f1']);
    expect(follows.count({ id: 'w1', windowId: 'w1' })).toBe(0);
  });

  it('ends with gone when the Server’s side exits, flushing what came first', async () => {
    const { sent, closed, start } = setup();
    const fake = start('w1', 'f1');
    fake.stdout.write('last\n');
    fake.exit({ code: 0, signal: null });
    await vi.advanceTimersByTimeAsync(10);
    expect(sent.at(-1)?.payload).toEqual({
      followId: 'f1',
      lines: [{ text: 'last', cut: false, at: null }],
      dropped: 0,
      ended: 'gone',
    });
    expect(closed).toEqual(['f1']);
  });

  it('stops on unfollow only for its own window, and every follow of a window that goes', async () => {
    const { sent, closed, follows, start } = setup();
    const a = start('w1', 'f1');
    const b = start('w1', 'f2');
    const c = start('w2', 'f3');
    follows.stop('f1', { id: 'w2', windowId: 'w2' });
    expect(a.state.killed).toBe(false);
    follows.stop('f1', { id: 'w1', windowId: 'w1' });
    follows.stop('f1', { id: 'w1', windowId: 'w1' });
    expect(a.state).toEqual({ killed: true, stdinEnded: true });
    follows.releaseOrigin({ id: 'w1', windowId: 'w1' });
    expect(b.state.killed).toBe(true);
    expect(c.state.killed).toBe(false);
    expect(follows.count({ id: 'w2', windowId: 'w2' })).toBe(1);
    follows.closeAll();
    expect(c.state.killed).toBe(true);
    await vi.advanceTimersByTimeAsync(10);
    expect(closed.sort()).toEqual(['f1', 'f2', 'f3']);
    // A follow the window stopped, or that went with it, sends nothing more.
    expect(sent).toEqual([]);
  });
});

describe('a log window the session cut', () => {
  const SIZE = 10 * DEPLOY_LOG_READ_MAX_BYTES;
  const source: CheckedSource = {
    id: 'app',
    kind: 'app',
    path: '/var/www/shop/current/storage/logs/laravel.log',
    root: false,
    reason: null,
    available: true,
    size: SIZE,
  };
  /** Answers each read in turn, with whether the session cut it; the read itself always went well. */
  function cutting(answers: { stdout: string; truncated: boolean }[], sent: string[]): SshSession {
    return {
      exec: (command) => {
        sent.push(command);
        const marker = /LOGS_MARKER=\W*([0-9a-f]{32})/.exec(command)?.[1] ?? '';
        const { stdout, truncated } = answers[sent.length - 1] ?? { stdout: '', truncated: false };
        return Promise.resolve({
          stdout,
          stderr: `\u001e${marker}\u001fstatus\u001f0\n`,
          code: 0,
          truncated,
        });
      },
      spawn: () => Promise.reject(new Error('no')),
      close: () => Promise.resolve(),
    };
  }
  const cut = { stdout: 'one\ntwo\nthr', truncated: true };
  const bytesOf = (command: string) => Number(/LOGS_BYTES=(\d+)/.exec(command)?.[1]);

  it('reads it again, ending at the same place with a quarter of the bytes, so the next page loses no line', async () => {
    const sent: string[] = [];
    const read = await readSource(cutting([cut, { stdout: 'three\n', truncated: false }], sent), {
      source,
      envFile: '',
      rootLogs: DEPLOY_ROOT_LOGS,
    });
    expect(read.lines.map((line) => line.text)).toEqual(['three']);
    // The page before this one ends where the re-read's window starts, never where the cut one's did.
    const quarter = DEPLOY_LOG_READ_MAX_BYTES / 4;
    expect(read).toMatchObject({ from: SIZE - quarter - 1, atStart: false });
    expect(sent.map(bytesOf)).toEqual([DEPLOY_LOG_READ_MAX_BYTES + 1, quarter + 1]);
  });

  it('is refused when the re-read is cut too, with nothing shown', async () => {
    const sent: string[] = [];
    const error = await readSource(cutting([cut, cut], sent), {
      source,
      envFile: '',
      rootLogs: DEPLOY_ROOT_LOGS,
    }).catch((caught: unknown) => caught);
    expect(error).toMatchObject({
      code: 'TOOL_FAILED',
      message: 'Could not read the log on the server: the server’s answer was longer than the read takes.',
    });
    expect(sent).toHaveLength(2);
  });
});
