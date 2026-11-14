import { MONITOR_LOG_KINDS, type MonitorLogKind } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { parse } from '../parse';
import type { ParseContext, ParsedEntry } from '../types';

// Monitor applet design §4.5 (WP 16.4): one parser per kind, its level on the 0–5 scale, and its time in UTC. The
// server here is at +01:00, so a time written without an offset is an hour ahead of UTC.

const CTX: ParseContext = {
  readAt: '2026-11-14T10:05:00.000Z',
  offsetMinutes: 60,
  appRoot: '/var/www/shop/current',
};

function one(kind: MonitorLogKind, line: string, ctx: ParseContext = CTX): ParsedEntry {
  const { entries, carry } = parse(kind, `${line}\n`, null, ctx);
  expect(carry).toBeNull();
  expect(entries).toHaveLength(1);
  return entries[0]!;
}

describe('a level named in the line (security review)', () => {
  it('reads only real level names: `level=constructor` from a login attempt is an ordinary level', () => {
    for (const [kind, line] of [
      [
        'auth',
        'Nov 14 10:00:00 web-1 sshd[812]: Connection closed by invalid user level=constructor 203.0.113.9 port 22 [preauth]',
      ],
      ['generic', 'worker started level=__proto__ pid=7'],
    ] as const)
      expect(typeof one(kind, line).level, kind).toBe('number');
  });
});

describe('nginx', () => {
  it('reads a combined access line with its request time; 5xx is an error, 4xx a warning', () => {
    const entry = one(
      'nginxAccess',
      '203.0.113.9 - - [14/Nov/2026:11:00:00 +0100] "GET /orders/42?page=2 HTTP/1.1" 502 157 "-" "curl/8.5.0" 0.051',
    );
    expect(entry).toMatchObject({ at: '2026-11-14T10:00:00.000Z', approx: false, level: 4 });
    expect(entry.access).toEqual({
      address: '203.0.113.9',
      method: 'GET',
      path: '/orders/42?page=2',
      status: 502,
      bytes: 157,
      referer: null,
      agent: 'curl/8.5.0',
      seconds: 0.051,
    });
    const notFound = one(
      'nginxAccess',
      '203.0.113.9 - ada [14/Nov/2026:11:00:00 +0100] "GET /x HTTP/2.0" 404 - "https://shop.example.com/" "Mozilla/5.0"',
    );
    expect(notFound).toMatchObject({
      level: 3,
      access: { bytes: null, seconds: null, referer: 'https://shop.example.com/' },
    });
    expect(
      one('nginxAccess', '203.0.113.9 - - [14/Nov/2026:11:00:00 +0100] "GET / HTTP/1.1" 200 5 "-" "-"').level,
    ).toBe(1);
  });

  it('reads an error line in the server’s time, with its client, server, request and upstream split out', () => {
    const entry = one(
      'nginxError',
      '2026/11/14 11:00:00 [error] 1234#1234: *56 connect() failed (111: Connection refused) while connecting to upstream, client: 203.0.113.9, server: shop.example.com, request: "GET /orders HTTP/1.1", upstream: "http://127.0.0.1:8000/orders", host: "shop.example.com"',
    );
    expect(entry).toMatchObject({ at: '2026-11-14T10:00:00.000Z', approx: false, level: 4 });
    expect(entry.message).toMatch(/^connect\(\) failed/);
    expect(entry.nginx).toEqual({
      client: '203.0.113.9',
      server: 'shop.example.com',
      request: 'GET /orders HTTP/1.1',
      upstream: 'http://127.0.0.1:8000/orders',
    });
    expect(one('nginxError', '2026/11/14 11:00:00 [warn] 1#1: conflicting server name').level).toBe(3);
    expect(one('nginxError', '2026/11/14 11:00:00 [emerg] 1#1: bind() failed').level).toBe(5);
  });

  it('reads a PHP fatal error from FastCGI’s stderr as an exception', () => {
    const entry = one(
      'nginxError',
      '2026/11/14 11:00:00 [error] 9#9: *3 FastCGI sent in stderr: "PHP message: PHP Fatal error:  Uncaught RuntimeException: boom in /var/www/shop/releases/42/app/Jobs/Sync.php:17" while reading response header from upstream, client: 203.0.113.9, server: shop.example.com, request: "POST /sync HTTP/1.1", upstream: "fastcgi://unix:/run/php/php8.3-fpm.sock:"',
    );
    expect(entry.exception).toEqual({
      class: 'RuntimeException',
      message: 'boom',
      file: '/var/www/shop/releases/42/app/Jobs/Sync.php',
      line: 17,
      frames: [],
    });
  });
});

describe('PHP-FPM', () => {
  it('reads the pool, and makes pm.max_children, a signal and a PHP fatal errors', () => {
    const full = one(
      'phpFpm',
      '[14-Nov-2026 11:00:00] WARNING: [pool www] server reached pm.max_children setting (5), consider raising it',
    );
    expect(full).toMatchObject({ at: '2026-11-14T10:00:00.000Z', level: 4, unit: 'www' });
    expect(one('phpFpm', '[14-Nov-2026 11:00:01] NOTICE: fpm is running, pid 1')).toMatchObject({
      level: 2,
      unit: null,
    });
    expect(
      one(
        'phpFpm',
        '[14-Nov-2026 11:00:02] WARNING: [pool www] child 812 exited on signal 11 (SIGSEGV) after 3.2 seconds from start',
      ).level,
    ).toBe(4);
    const fatal = one(
      'phpFpm',
      '[14-Nov-2026 11:00:03] WARNING: [pool www] child 813 said into stderr: "PHP Fatal error:  Allowed memory size of 134217728 bytes exhausted (tried to allocate 20480 bytes) in /var/www/shop/releases/42/vendor/x/y.php on line 12"',
    );
    expect(fatal.level).toBe(4);
    expect(fatal.exception).toMatchObject({
      class: 'PHP Fatal error',
      message: 'Allowed memory size of 134217728 bytes exhausted (tried to allocate 20480 bytes)',
      file: '/var/www/shop/releases/42/vendor/x/y.php',
      line: 12,
    });
  });
});

describe('databases', () => {
  it('reads MySQL 8 and MariaDB lines', () => {
    expect(
      one(
        'mysql',
        '2026-11-14T10:00:00.123456Z 12 [Warning] [MY-013360] [Server] Plugin mysql_native_password is deprecated',
      ),
    ).toMatchObject({ at: '2026-11-14T10:00:00.123Z', level: 3 });
    expect(
      one('mysql', '2026-11-14T10:00:01.000000Z 0 [System] [MY-010931] [Server] ready for connections.')
        .level,
    ).toBe(2);
    expect(
      one(
        'mysql',
        '2026-11-14T10:00:02.000000Z 8 [Error] [MY-012592] [InnoDB] Operating system error number 2.',
      ).level,
    ).toBe(4);
    expect(one('mysql', '2026-11-14 11:00:00 0 [Note] InnoDB: Buffer pool(s) load completed')).toMatchObject({
      at: '2026-11-14T10:00:00.000Z',
      level: 1,
    });
    expect(
      one('mysql', "2026-11-14  9:05:00 3 [ERROR] mariadbd: Table 'shop.orders' is marked as crashed"),
    ).toMatchObject({
      at: '2026-11-14T08:05:00.000Z',
      level: 4,
    });
  });

  it('reads Redis lines: # is a warning', () => {
    expect(one('redis', '1:M 14 Nov 2026 11:00:00.123 * Ready to accept connections tcp')).toMatchObject({
      at: '2026-11-14T10:00:00.123Z',
      level: 2,
      message: 'Ready to accept connections tcp',
    });
    expect(
      one('redis', '1:M 14 Nov 2026 11:00:01.000 # WARNING Memory overcommit must be enabled!').level,
    ).toBe(3);
  });
});

describe('the journal', () => {
  const at = '2026-11-14T10:00:00.000Z';
  const micros = String(Date.parse(at) * 1000);
  const line = (fields: Record<string, unknown>) =>
    JSON.stringify({ __CURSOR: 's=ab;i=1', __REALTIME_TIMESTAMP: micros, ...fields });

  it('maps PRIORITY to the scale, and keeps the unit, the time and the cursor', () => {
    const entry = one(
      'journal',
      line({
        PRIORITY: '3',
        _SYSTEMD_UNIT: 'nginx.service',
        SYSLOG_IDENTIFIER: 'nginx',
        _PID: '812',
        MESSAGE: 'bind() failed',
      }),
    );
    expect(entry).toMatchObject({
      at,
      approx: false,
      level: 4,
      unit: 'nginx.service',
      message: 'bind() failed',
      cursor: 's=ab;i=1',
    });
    const levels = ['0', '2', '4', '5', '6', '7'].map(
      (p) => one('journal', line({ PRIORITY: p, MESSAGE: 'x' })).level,
    );
    expect(levels).toEqual([5, 5, 3, 2, 1, 0]);
    expect(one('journal', line({ SYSLOG_IDENTIFIER: 'kernel', MESSAGE: 'x' })).unit).toBe('kernel');
  });

  it('decodes a MESSAGE given as bytes with replacement, and splits a multi-line one', () => {
    expect(one('journal', line({ MESSAGE: [104, 105, 255] })).message).toBe('hi\uFFFD');
    expect(one('journal', line({ MESSAGE: 'first\nsecond\nthird' }))).toMatchObject({
      message: 'first',
      detail: 'second\nthird',
    });
  });

  it('reads a line that isn’t a journal record as a generic one', () => {
    expect(one('journal', '{"MESSAGE": 42, "PRIORITY": "x"}')).toMatchObject({
      approx: true,
      at: CTX.readAt,
    });
    expect(one('journal', 'not json at all ERROR').level).toBe(4);
  });
});

describe('auth.log', () => {
  it('reads sshd’s accepted, failed and invalid-user lines, in classic and RFC 3339 syslog', () => {
    expect(
      one(
        'auth',
        'Nov 14 11:00:00 web-1 sshd[901]: Accepted publickey for deploy from 203.0.113.9 port 51515 ssh2: ED25519 SHA256:Xq',
      ),
    ).toMatchObject({
      at: '2026-11-14T10:00:00.000Z',
      level: 1,
      unit: 'sshd',
      ssh: { outcome: 'accepted', user: 'deploy', address: '203.0.113.9', method: 'publickey' },
    });
    expect(
      one(
        'auth',
        '2026-11-14T11:00:01.123456+01:00 web-1 sshd[902]: Failed password for invalid user admin from 198.51.100.7 port 4242 ssh2',
      ),
    ).toMatchObject({
      at: '2026-11-14T10:00:01.123Z',
      level: 3,
      ssh: { outcome: 'invalidUser', user: 'admin', address: '198.51.100.7', method: 'password' },
    });
    expect(
      one(
        'auth',
        'Nov 14 11:00:02 web-1 sshd[903]: Failed password for root from 198.51.100.7 port 4243 ssh2',
      ).ssh,
    ).toEqual({
      outcome: 'failed',
      user: 'root',
      address: '198.51.100.7',
      method: 'password',
    });
    expect(
      one('auth', 'Nov 14 11:00:03 web-1 sshd[904]: Invalid user oracle from 198.51.100.8 port 5000').ssh,
    ).toEqual({
      outcome: 'invalidUser',
      user: 'oracle',
      address: '198.51.100.8',
      method: null,
    });
  });

  it('puts a December line read in January in the year before', () => {
    const january = { ...CTX, readAt: '2027-01-02T08:00:00.000Z', offsetMinutes: 0 };
    expect(
      one('auth', 'Dec 31 23:59:00 web-1 CRON[1]: pam_unix(cron:session): session opened', january).at,
    ).toBe('2026-12-31T23:59:00.000Z');
  });
});

describe('Supervisor and workers', () => {
  it('makes an unexpected exit and the FATAL state errors, with the program as the unit', () => {
    expect(
      one('supervisor', '2026-11-14 11:00:00,123 INFO exited: worker_00 (exit status 1; not expected)'),
    ).toMatchObject({
      at: '2026-11-14T10:00:00.123Z',
      level: 4,
      unit: 'worker_00',
    });
    expect(
      one(
        'supervisor',
        '2026-11-14 11:00:01,000 INFO gave up: worker_00 entered FATAL state, too many start retries too quickly',
      ).level,
    ).toBe(4);
    expect(one('supervisor', "2026-11-14 11:00:02,000 INFO spawned: 'worker_00' with pid 77")).toMatchObject({
      level: 1,
      unit: 'worker_00',
    });
    expect(one('supervisor', '2026-11-14 11:00:03,000 CRIT Supervisor is running as root').level).toBe(5);
  });

  it('reads Laravel’s queue:work lines, in UTC: FAIL is an error, by job class', () => {
    expect(
      one('worker', '  2026-11-14 10:00:00 App\\Jobs\\SendInvoice .................. RUNNING'),
    ).toMatchObject({
      at: '2026-11-14T10:00:00.000Z',
      level: 1,
      unit: 'App\\Jobs\\SendInvoice',
    });
    expect(
      one('worker', '  2026-11-14 10:00:01 App\\Jobs\\SendInvoice ............ 12.58ms FAIL').level,
    ).toBe(4);
    expect(one('worker', '  2026-11-14 10:00:01 App\\Jobs\\SendInvoice ............ 3s DONE').level).toBe(1);
    expect(one('worker', 'Some other output')).toMatchObject({ approx: true, level: 1, unit: null });
  });
});

describe('Docker and generic lines', () => {
  it('takes the time from Docker’s prefix, and the inner parser from the image', () => {
    const nginx = one(
      'docker',
      '2026-11-14T10:00:00.123456789Z 203.0.113.9 - - [14/Nov/2026:10:00:00 +0000] "GET / HTTP/1.1" 500 12 "-" "curl/8"',
      { ...CTX, image: 'nginx:1.27' },
    );
    expect(nginx).toMatchObject({
      at: '2026-11-14T10:00:00.123Z',
      approx: false,
      level: 4,
      access: { status: 500 },
    });
    expect(one('docker', '2026-11-14T10:00:00Z panic: oops', { ...CTX, image: 'busybox' })).toMatchObject({
      at: '2026-11-14T10:00:00.000Z',
      level: 5,
      message: 'panic: oops',
    });
  });

  it('reads a level from words, and a leading time when there is one', () => {
    expect(one('generic', 'ERROR something broke')).toMatchObject({ level: 4, approx: true, at: CTX.readAt });
    expect(one('generic', 'all good')).toMatchObject({ level: 1, approx: true });
    expect(one('generic', '2026-11-14 11:00:00 WARN disk almost full')).toMatchObject({
      level: 3,
      approx: false,
      at: '2026-11-14T10:00:00.000Z',
    });
    expect(one('generic', '0 errors, Errors elsewhere').level).toBe(1);
  });

  it('keeps a journal cursor only when it is shaped like one', () => {
    const record = (cursor: string) => JSON.stringify({ __CURSOR: cursor, PRIORITY: '6', MESSAGE: 'x' });
    expect(one('journal', record('s=7a1c;i=1f2;b=9e0d;m=12ab;t=63a1;x=55c2')).cursor).toBe(
      's=7a1c;i=1f2;b=9e0d;m=12ab;t=63a1;x=55c2',
    );
    expect(one('journal', record("s=1'; rm -rf / #")).cursor).toBeUndefined();
  });

  it('never throws on a hostile line, and reads a megabyte of one in linear time', () => {
    const MB = 1024 * 1024;
    const deep = `{"message":"x","level_name":"ERROR","datetime":"2026-11-14","context":${'['.repeat(MB / 4)}${']'.repeat(MB / 4)}}`;
    expect(() => parse('laravel', `${deep}\n`, null, CTX)).not.toThrow();
    const hostile = [
      'x'.repeat(MB),
      '"'.repeat(MB),
      '['.repeat(MB),
      `[2026-11-14 10:00:00] a.ERROR: ${' {"'.repeat(MB / 3)}`,
      `#0 ${'('.repeat(MB)}`,
      `1:M 14 Nov 2026 ${' '.repeat(MB)}`,
      `203.0.113.9 - - [14/Nov/2026:10:00:00 +0000] "GET ${'/'.repeat(MB)}`,
      `2026/11/14 10:00:00 [error] 1#1: ${', client: "\\'.repeat(MB / 12)}`,
      `Nov 14 10:00:00 h sshd[1]: Failed ${'a '.repeat(MB / 2)}`,
      `  2026-11-14 10:00:00 Job ${'.'.repeat(MB)}`,
      `PHP Fatal error:  Uncaught X: ${' in /a'.repeat(MB / 6)}`,
    ];
    for (const kind of MONITOR_LOG_KINDS)
      for (const line of hostile) {
        const started = performance.now();
        expect(() => parse(kind, `${line}\n`, null, { ...CTX, image: 'nginx' })).not.toThrow();
        expect(performance.now() - started, `${kind}: ${line.slice(0, 40)}`).toBeLessThan(1000);
      }
  });

  it('gives a line whose time isn’t a real one the read time, marked approximate', () => {
    expect(one('nginxError', '2026/13/40 11:00:00 [error] 1#1: x')).toMatchObject({
      approx: true,
      at: CTX.readAt,
    });
  });
});
