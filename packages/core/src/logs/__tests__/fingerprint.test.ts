import type { MonitorLogKind } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { fingerprint } from '../fingerprint';
import { normalizeMessage } from '../normalize';
import { parse } from '../parse';
import { redact } from '../redact';
import type { Fingerprint, ParseContext } from '../types';

// Monitor applet design §4.5, Fingerprints: an entry at error level and above gets a group key from its kind and its
// normalized parts. The same error with other ids, line numbers or releases is one group; another exception class is
// another. The culprit is the first in-app frame without the release folder, and the release is that folder's id.

const CTX: ParseContext = {
  readAt: '2026-11-14T10:05:00.000Z',
  offsetMinutes: 0,
  appRoot: '/var/www/shop/current',
};
const APP_ROOT = CTX.appRoot;

function print(kind: MonitorLogKind, text: string, appRoot: string | null = APP_ROOT): Fingerprint | null {
  const first = parse(kind, `${text}\n`, null, CTX);
  const [entry] = [...first.entries, ...parse(kind, '', first.carry, CTX).entries];
  return fingerprint(redact(entry!, kind), kind, appRoot);
}
const key = (kind: MonitorLogKind, text: string): string | undefined => print(kind, text)?.key;

const laravelError = (exception: string, message: string, release: string, line: number, logged = message) =>
  [
    `[2026-11-14 10:00:00] production.ERROR: ${logged} {"exception":"[object] (${exception}(code: 0): ${message} at /var/www/shop/releases/${release}/vendor/laravel/framework/src/Illuminate/Database/Connection.php:${line + 700})`,
    '[stacktrace]',
    `#0 /var/www/shop/releases/${release}/vendor/laravel/framework/src/Illuminate/Database/Query/Builder.php(${line + 100}): Illuminate\\\\Database\\\\Connection->select()`,
    `#1 /var/www/shop/releases/${release}/app/Models/Order.php(${line}): Illuminate\\\\Database\\\\Eloquent\\\\Builder->first()`,
    `#2 /var/www/shop/releases/${release}/app/Http/Controllers/OrderController.php(27): App\\\\Models\\\\Order::findForUser()`,
    '#3 {main}',
    '"}',
  ].join('\n');

describe('normalizeMessage', () => {
  it('replaces numbers, ids, quoted strings, addresses, release folders and URLs with placeholders', () => {
    expect(
      normalizeMessage(
        'Order 1234 for ada@example.com from 203.0.113.9:443 and 2001:db8::1 failed in /var/www/shop/releases/20261114/app/x.php, ' +
          'id 3f2b9c7e-1d2a-4b8e-9c3d-1a2b3c4d5e6f hash 5f2b9c7e1a2b3c4d "a quote" and \'single\' at 10:00:00, see https://shop.example.com/orders/42/items?x=1',
      ),
    ).toBe(
      'Order <n> for <email> from <ip> and <ip> failed in /var/www/shop/releases/<release>/app/x.php, id <id> hash <id> <s> and <s> at <n>:<n>:<n>, see /orders/<n>/items',
    );
    expect(normalizeMessage("can't connect to worker_07 on php8.3-fpm")).toBe(
      "can't connect to worker_<n> on php8.3-fpm",
    );
  });

  it('stays linear on a megabyte of hostile text', () => {
    const MB = 1024 * 1024;
    for (const text of [
      'a'.repeat(MB),
      `${'a.'.repeat(MB / 2)}@`,
      '1:'.repeat(MB / 2),
      '"'.repeat(MB),
      'http://'.repeat(MB / 7),
    ]) {
      const started = performance.now();
      normalizeMessage(text);
      expect(performance.now() - started).toBeLessThan(1000);
    }
  });
});

describe('exceptions', () => {
  it('groups by class, normalized message and the first in-app frame as file:call, whatever the ids, lines and release', () => {
    const one = print(
      'laravel',
      laravelError('Illuminate\\\\Database\\\\QueryException', 'No order 1234', '42', 12),
    );
    const two = print(
      'laravel',
      laravelError('Illuminate\\\\Database\\\\QueryException', 'No order 98765', '43', 19),
    );
    expect(one?.key).toMatch(/^[0-9a-f]{32}$/);
    expect(two?.key).toBe(one?.key);
    expect(one).toMatchObject({
      title: 'Illuminate\\Database\\QueryException: No order 1234',
      culprit: 'app/Models/Order.php:12',
      release: '42',
    });
    const other = print('laravel', laravelError('TypeError', 'No order 1234', '42', 12));
    expect(other?.key).not.toBe(one?.key);
  });

  it('without an app root, takes the first frame outside vendor/ and drops only the release folder', () => {
    const found = print('laravel', laravelError('RuntimeException', 'boom', '42', 12), null);
    expect(found).toMatchObject({ culprit: '/var/www/shop/app/Models/Order.php:12', release: '42' });
  });

  it('groups a PHP fatal error by its class, message and place', () => {
    const fatal = (line: number, pid: number) =>
      `[14-Nov-2026 10:00:0${line % 10}] WARNING: [pool www] child ${pid} said into stderr: "PHP Fatal error:  Uncaught RuntimeException: boom in /var/www/shop/releases/4${line % 10}/app/Jobs/Sync.php:${line}"`;
    expect(key('phpFpm', fatal(17, 812))).toBe(key('phpFpm', fatal(23, 913)));
    expect(print('phpFpm', fatal(17, 812))).toMatchObject({
      title: 'RuntimeException: boom',
      culprit: 'app/Jobs/Sync.php:17',
    });
  });
});

describe('the other kinds', () => {
  const nginx = (client: string, path: string, upstream: string) =>
    `2026/11/14 10:00:00 [error] 1#1: *${client.length} connect() failed (111: Connection refused) while connecting to upstream, client: ${client}, server: shop, request: "GET ${path} HTTP/1.1", upstream: "${upstream}"`;

  it('groups nginx errors by level, message without its parts, and upstream', () => {
    const one = print('nginxError', nginx('203.0.113.9', '/orders/1', 'http://127.0.0.1:8000/orders/1'));
    expect(key('nginxError', nginx('198.51.100.7', '/cart?x=2', 'http://127.0.0.1:8000/cart'))).toBe(
      one?.key,
    );
    expect(
      key('nginxError', nginx('203.0.113.9', '/orders/1', 'fastcgi://unix:/run/php/php8.3-fpm.sock:')),
    ).not.toBe(one?.key);
    expect(one?.title).toBe('connect() failed (<n>: Connection refused) while connecting to upstream');
  });

  it('groups 5xx access lines by method, normalized path and status; others have none', () => {
    const access = (request: string, status: number) =>
      `203.0.113.9 - - [14/Nov/2026:10:00:00 +0000] "${request} HTTP/1.1" ${status} 1 "-" "-"`;
    const one = print('nginxAccess', access('GET /orders/42', 502));
    expect(key('nginxAccess', access('GET /orders/43?token=x', 502))).toBe(one?.key);
    expect(key('nginxAccess', access('POST /orders/42', 502))).not.toBe(one?.key);
    expect(key('nginxAccess', access('GET /orders/42', 503))).not.toBe(one?.key);
    expect(one?.title).toBe('GET /orders/<n> 502');
    expect(print('nginxAccess', access('GET /orders/42', 404))).toBeNull();
  });

  it('groups units and Supervisor programs by their name and normalized message', () => {
    const journal = (unit: string, message: string) =>
      JSON.stringify({ PRIORITY: '3', _SYSTEMD_UNIT: unit, MESSAGE: message });
    expect(key('journal', journal('nginx.service', 'bind() to 0.0.0.0:80 failed (98)'))).toBe(
      key('journal', journal('nginx.service', 'bind() to 0.0.0.0:443 failed (98)')),
    );
    expect(key('journal', journal('php8.3-fpm.service', 'bind() failed'))).not.toBe(
      key('journal', journal('nginx.service', 'bind() failed')),
    );
    const exited = (program: string) =>
      `2026-11-14 10:00:00,000 INFO exited: ${program} (exit status 1; not expected)`;
    expect(key('supervisor', exited('worker_00'))).toBe(key('supervisor', exited('worker_01')));
  });

  it('groups a failed queue job by its class', () => {
    const failed = (job: string, at: string) => `  2026-11-14 ${at} ${job} .......... 12.58ms FAIL`;
    expect(key('worker', failed('App\\Jobs\\SendInvoice', '10:00:00'))).toBe(
      key('worker', failed('App\\Jobs\\SendInvoice', '11:30:00')),
    );
    expect(key('worker', failed('App\\Jobs\\SendInvoice', '10:00:00'))).not.toBe(
      key('worker', failed('App\\Jobs\\Refund', '10:00:00')),
    );
  });

  it('gives an entry below error level no group, and cuts a title at 300 characters', () => {
    expect(print('generic', 'WARN slow')).toBeNull();
    expect(print('generic', `ERROR ${'word '.repeat(200)}`)!.title.length).toBeLessThanOrEqual(300);
  });
});
