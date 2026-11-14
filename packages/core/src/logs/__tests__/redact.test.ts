import type { MonitorLogKind } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { parse } from '../parse';
import { redact } from '../redact';
import type { ParseContext, ParsedEntry } from '../types';

// Monitor applet design §4.5, Redaction: in the core, before anything is stored. Control characters go (tab kept),
// secret shapes are replaced, a URL query's secret values go in access and error lines, Laravel's JSON context is
// redacted by key, and SQL in database logs loses its literals. A PHP frame's arguments go too (a trace can hold a
// password passed to PDO). Each step is linear in the text's length.

const CTX: ParseContext = { readAt: '2026-11-14T10:05:00.000Z', offsetMinutes: 0, appRoot: null };
const SECRET = 'hunter2-hunter2';
const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl';

function parsed(kind: MonitorLogKind, text: string): ParsedEntry[] {
  const first = parse(kind, text.endsWith('\n') ? text : `${text}\n`, null, CTX);
  return [...first.entries, ...parse(kind, '', first.carry, CTX).entries];
}
const redacted = (kind: MonitorLogKind, text: string): ParsedEntry[] =>
  parsed(kind, text).map((entry) => redact(entry, kind));
const all = (entry: ParsedEntry): string => JSON.stringify(entry);

describe('every kind', () => {
  it('strips control, ANSI and bidi characters but keeps tabs, and cuts the message at 4 KiB and the detail at 32 KiB', () => {
    const [entry] = redacted('generic', 'a\u0007b\tc\u001b[31mred\u001b[0m \u202Eevil');
    expect(entry!.message).toBe('ab\tcred evil');
    const [long] = redacted('generic', `ERROR ${'é'.repeat(5000)}`);
    expect(Buffer.byteLength(long!.message)).toBeLessThanOrEqual(4096);
    const [laravel] = redacted(
      'laravel',
      `[2026-11-14 10:00:00] local.ERROR: x {"a":1}\n${'y'.repeat(60 * 1024)}`,
    );
    expect(Buffer.byteLength(laravel!.detail!)).toBeLessThanOrEqual(32 * 1024);
  });

  it('replaces secret shapes in the message, the detail and the exception', () => {
    const [entry] = redacted(
      'laravel',
      [
        `[2026-11-14 10:00:00] local.ERROR: Login failed password=${SECRET} {"exception":"[object] (RuntimeException(code: 0): Bearer ${JWT} at /app/x.php:3)`,
        `#0 /app/y.php(9): App\\\\Auth->check()`,
        `token ${'a1'.repeat(20)}`,
        '"}',
      ].join('\n'),
    );
    for (const secret of [SECRET, JWT, 'a1'.repeat(20)]) expect(all(entry!)).not.toContain(secret);
    expect(entry!.message).toBe('Login failed password=[redacted]');
    expect(entry!.exception).toMatchObject({ class: 'RuntimeException', file: '/app/x.php', line: 3 });
  });

  it('drops a PHP frame’s arguments', () => {
    const [entry] = redacted(
      'laravel',
      `[2026-11-14 10:00:00] local.ERROR: x {"exception":"[object] (PDOException(code: 0): no at /app/x.php:3)\n#0 /app/x.php(10): PDO->__construct('mysql:host=db', 'root', '${SECRET}')\n#1 {main}\n"}`,
    );
    expect(entry!.detail).not.toContain(SECRET);
    expect(entry!.detail).toContain('#0 /app/x.php(10): PDO->__construct(…)');
  });

  // Dev run 2026-11-14 night: every detail line is read the same way, its first one too (map's index used to pass as
  // `anywhere`, so only the lines after the first were searched past their start).
  it('drops a frame’s arguments anywhere in each line of the detail, its first line too', () => {
    const [entry] = redacted(
      'laravel',
      [
        '[2026-11-14 10:00:00] local.ERROR: x',
        `wrapped: #0 /app/Db.php(12): PDO->__construct('mysql:host=db', 'app', '${SECRET}')`,
        `again: #1 /app/x.php(3): App\\Db->open('${SECRET}')`,
      ].join('\n'),
    );
    expect(entry!.detail).not.toContain(SECRET);
    expect(entry!.detail).toContain('wrapped: #0 /app/Db.php(12): PDO->__construct(…)');
    expect(entry!.detail).toContain('again: #1 /app/x.php(3): App\\Db->open(…)');
  });

  it('drops a frame’s arguments where nginx and PHP-FPM print PHP’s stderr in a message', () => {
    for (const [kind, line] of [
      [
        'phpFpm',
        `[14-Nov-2026 10:00:00] WARNING: [pool www] child 12 said into stderr: "#0 /app/Db.php(12): PDO->__construct('mysql:host=db', 'app', '${SECRET}', NULL)"`,
      ],
      ['nginxError', `#0 /var/www/app/src/Db.php(12): PDO->__construct('mysql:host=db', 'app', '${SECRET}')`],
    ] as const) {
      const [entry] = redacted(kind, line);
      expect(all(entry!), kind).not.toContain(SECRET);
    }
    const [fpm] = redacted(
      'phpFpm',
      `[14-Nov-2026 10:00:00] WARNING: [pool www] child 12 said into stderr: "#0 /app/Db.php(12): PDO->__construct('app', '${SECRET}')"`,
    );
    expect(fpm!.message).toContain('PDO->__construct(…)"');
  });

  it('never changes the entry it is given', () => {
    const [entry] = parsed('generic', `password=${SECRET}`);
    const before = JSON.stringify(entry);
    redact(entry!, 'generic');
    expect(JSON.stringify(entry)).toBe(before);
  });
});

describe('access and error lines', () => {
  it('redacts a query’s secret values, token, signature, code and state included, wherever the URL shows', () => {
    const query = `token=t-998877&page=2&code=4/0AeanS0Zabc&state=st-123&signature=sig-456&q=shoes`;
    const [access] = redacted(
      'nginxAccess',
      `203.0.113.9 - - [14/Nov/2026:10:00:00 +0000] "GET /auth/callback?${query} HTTP/1.1" 500 1 "https://shop.example.com/login?api_key=k-1" "curl/8"`,
    );
    expect(access!.access!.path).toBe(
      '/auth/callback?token=[redacted]&page=2&code=[redacted]&state=[redacted]&signature=[redacted]&q=shoes',
    );
    expect(access!.access!.referer).toBe('https://shop.example.com/login?api_key=[redacted]');
    for (const secret of ['t-998877', '4/0AeanS0Zabc', 'st-123', 'sig-456', 'k-1'])
      expect(all(access!)).not.toContain(secret);

    const [error] = redacted(
      'nginxError',
      `2026/11/14 10:00:00 [error] 1#1: *2 upstream timed out, client: 203.0.113.9, server: shop, request: "GET /reset?${query} HTTP/1.1", upstream: "http://127.0.0.1:8000/reset?${query}"`,
    );
    for (const secret of ['t-998877', '4/0AeanS0Zabc', 'st-123', 'sig-456'])
      expect(all(error!)).not.toContain(secret);
    expect(error!.nginx!.request).toContain('page=2&');
  });
});

describe('Laravel’s context', () => {
  it('redacts a JSON context by key, at any depth', () => {
    const line = JSON.stringify({
      message: 'Charge',
      context: { user: { id: 7, api_token: 'tok-998877' }, card: { number: '4242' } },
      level_name: 'INFO',
      datetime: '2026-11-14T10:00:00+00:00',
    });
    const [entry] = redacted('laravel', line);
    expect(entry!.detail).not.toContain('tok-998877');
    expect(JSON.parse(entry!.detail!)).toMatchObject({ user: { id: 7 } });
  });

  it('redacts secret shapes in a JSON context’s values under keys that aren’t secret-named', () => {
    for (const line of [
      '[2026-11-14 10:00:00] production.WARNING: Queue connection failed {"connection":"redis://default:Sup3rS3cret@10.0.0.7:6379"}',
      JSON.stringify({
        message: 'Login failed',
        context: { jwt: JWT, header: `Bearer ${SECRET}` },
        level_name: 'WARNING',
        datetime: '2026-11-14T10:00:00+00:00',
      }),
    ]) {
      const [entry] = redacted('laravel', line);
      expect(all(entry!)).not.toMatch(/Sup3rS3cret|eyJhbGci|hunter2/);
    }
  });
});

describe('SQL in database logs', () => {
  it('replaces PostgreSQL’s literals in a logged statement and a STATEMENT line, across its lines', () => {
    const entries = redacted(
      'postgresql',
      [
        `2026-11-14 10:00:00.000 UTC [7] app@shop LOG:  statement: ALTER ROLE app PASSWORD '${SECRET}'`,
        `2026-11-14 10:00:01.000 UTC [7] app@shop ERROR:  syntax error at or near "x"`,
        `2026-11-14 10:00:01.000 UTC [7] app@shop STATEMENT:  SELECT 42, 'multi`,
        `\tline ${SECRET}' FROM t`,
        `2026-11-14 10:00:02.000 UTC [7] app@shop LOG:  execute <unnamed>: SELECT * FROM users WHERE email = 'ada@example.com'`,
        `2026-11-14 10:00:02.000 UTC [7] app@shop DETAIL:  parameters: $1 = '${SECRET}'`,
      ].join('\n'),
    );
    expect(entries.map((e) => e.message)).toEqual([
      'statement: ALTER ROLE app PASSWORD ?',
      'syntax error at or near "x"',
      'execute <unnamed>: SELECT * FROM users WHERE email = ?',
    ]);
    expect(entries[1]!.detail).toBe('STATEMENT:  SELECT ?, ? FROM t');
    expect(entries[2]!.detail).toBe('DETAIL:  parameters: $1 = ?');
    expect(entries.map(all).join('')).not.toContain(SECRET);
  });

  it('replaces the literals in a database container’s output too', () => {
    const entries = parse(
      'docker',
      `2026-11-14T10:00:00Z 2026-11-14 10:00:00.000 UTC [7] app@shop LOG:  statement: ALTER ROLE app PASSWORD '${SECRET}'\n`,
      null,
      { ...CTX, image: 'postgres:16' },
    );
    const [entry] = [
      ...entries.entries,
      ...parse('docker', '', entries.carry, { ...CTX, image: 'postgres:16' }).entries,
    ];
    expect(redact(entry!, 'docker').message).toBe('statement: ALTER ROLE app PASSWORD ?');
  });

  it('replaces MySQL’s literals in a logged query', () => {
    const [entry] = redacted(
      'mysql',
      `2026-11-14T10:00:00.000000Z 9 [Error] [MY-010584] [Repl] Error 'Duplicate entry' on query. Default database: 'shop'. Query: 'INSERT INTO users VALUES ('${SECRET}', 42)', Error_code: MY-001062`,
    );
    expect(entry!.message).toContain("Query: 'INSERT INTO users VALUES (?, ?)', Error_code");
    expect(entry!.message).not.toContain(SECRET);
  });
});

describe('auth.log', () => {
  it('redacts secret shapes in sudo’s COMMAND=', () => {
    const [entry] = redacted(
      'auth',
      `Nov 14 10:00:00 web-1 sudo:   deploy : TTY=pts/0 ; PWD=/home/deploy ; USER=root ; COMMAND=/usr/bin/mysql --password=${SECRET} -e select`,
    );
    expect(entry!.message).not.toContain(SECRET);
    expect(entry!.message).toContain('COMMAND=/usr/bin/mysql --password=[redacted]');
  });
});

describe('time', () => {
  const MB = 1024 * 1024;
  const timed = (run: () => unknown): number => {
    const started = performance.now();
    run();
    return performance.now() - started;
  };

  it('stays linear on a megabyte of hostile text', () => {
    const access = `203.0.113.9 - - [14/Nov/2026:10:00:00 +0000] "GET /x?${'token=a&'.repeat(MB / 8)} HTTP/1.1" 500 1 "-" "-"`;
    const [entry] = parsed('nginxAccess', access);
    expect(timed(() => redact(entry!, 'nginxAccess'))).toBeLessThan(1000);
    const pg = parsed(
      'postgresql',
      `2026-11-14 10:00:00.000 UTC [7] LOG:  statement: SELECT '${"''".repeat(MB / 2)}`,
    );
    expect(timed(() => redact(pg[0]!, 'postgresql'))).toBeLessThan(1000);
    const frames = parsed(
      'laravel',
      `[2026-11-14 10:00:00] local.ERROR: x {"a":1}\n#0 ${'('.repeat(MB / 16)}`,
    );
    expect(timed(() => redact(frames[0]!, 'laravel'))).toBeLessThan(1000);
    expect(timed(() => parsed('generic', `${'\u202E'.repeat(MB)}`))).toBeLessThan(1000);
  });
});
