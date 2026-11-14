import { describe, expect, it } from 'vitest';

import { parse } from '../parse';
import type { ParseContext } from '../types';

// Monitor applet design §4.5: Laravel's stack trace and JSON context, and PostgreSQL's DETAIL, HINT, STATEMENT and
// CONTEXT lines, continue the entry before them. The last entry of a chunk stays open in the carry until the next
// entry starts, or an empty text ends it (a quiet cycle). An entry keeps at most 200 lines.

const CTX: ParseContext = { readAt: '2026-11-14T10:05:00.000Z', offsetMinutes: 60, appRoot: null };

const RELEASE = '/var/www/shop/releases/42';
const ERROR_ENTRY = [
  `[2026-11-14 10:00:00] production.ERROR: Division by zero {"userId":1,"exception":"[object] (DivisionByZeroError(code: 0): Division by zero at ${RELEASE}/app/Http/Controllers/OrderController.php:27)`,
  '[stacktrace]',
  `#0 ${RELEASE}/vendor/laravel/framework/src/Illuminate/Routing/Controller.php(54): App\\\\Http\\\\Controllers\\\\OrderController->store()`,
  '#1 [internal function]: Illuminate\\\\Routing\\\\Controller->callAction()',
  '#2 {main}',
  '"} ',
];
const INFO_LINE = '[2026-11-14 10:00:05] production.INFO: Order placed {"order":42} []';

describe('Laravel', () => {
  it('assembles a stack trace into its entry, in UTC, and carries the last entry', () => {
    const { entries, carry } = parse('laravel', [...ERROR_ENTRY, INFO_LINE, ''].join('\n'), null, CTX);
    expect(entries).toHaveLength(1);
    const [error] = entries;
    expect(error).toMatchObject({
      at: '2026-11-14T10:00:00.000Z',
      approx: false,
      level: 4,
      message: 'Division by zero',
    });
    expect(error!.detail).toContain('[stacktrace]');
    expect(error!.detail!.startsWith('{"userId":1,')).toBe(true);
    expect(error!.exception).toEqual({
      class: 'DivisionByZeroError',
      message: 'Division by zero',
      file: `${RELEASE}/app/Http/Controllers/OrderController.php`,
      line: 27,
      frames: [
        {
          file: `${RELEASE}/vendor/laravel/framework/src/Illuminate/Routing/Controller.php`,
          line: 54,
          call: 'App\\Http\\Controllers\\OrderController->store',
        },
        { file: null, line: null, call: 'Illuminate\\Routing\\Controller->callAction' },
      ],
    });
    expect(carry).toMatchObject({
      kind: 'laravel',
      entry: { level: 1, message: 'Order placed', detail: '{"order":42} []' },
    });

    // A quiet cycle ends it.
    const quiet = parse('laravel', '', carry, CTX);
    expect(quiet.entries.map((e) => e.message)).toEqual(['Order placed']);
    expect(quiet.carry).toBeNull();
  });

  it('continues an entry split across two chunks', () => {
    const first = parse('laravel', `${ERROR_ENTRY.slice(0, 3).join('\n')}\n`, null, CTX);
    expect(first.entries).toEqual([]);
    const second = parse('laravel', `${[...ERROR_ENTRY.slice(3), INFO_LINE].join('\n')}\n`, first.carry, CTX);
    expect(second.entries).toHaveLength(1);
    expect(second.entries[0]!.exception?.frames).toHaveLength(2);
    // The carry handed in is never changed.
    expect(first.carry!.entry.detail).not.toContain('{main}');
  });

  it('keeps an offset the line carries, and reads Monolog’s JSON lines', () => {
    const { carry } = parse(
      'laravel',
      '[2026-11-14T11:00:00.123456+01:00] local.WARNING: Slow query\n',
      null,
      CTX,
    );
    expect(carry!.entry).toMatchObject({ at: '2026-11-14T10:00:00.123Z', level: 3 });

    const json = JSON.stringify({
      message: 'Payment failed',
      context: {
        exception: {
          class: 'App\\Exceptions\\PaymentFailed',
          message: 'Card declined',
          code: 0,
          file: `${RELEASE}/app/Payments/Charge.php:31`,
          trace: [`${RELEASE}/app/Http/Controllers/PayController.php:18`],
        },
      },
      level: 400,
      level_name: 'ERROR',
      channel: 'production',
      datetime: '2026-11-14T10:00:00.000000+00:00',
      extra: {},
    });
    const entry = parse('laravel', `${json}\n`, null, CTX).carry!.entry;
    expect(entry).toMatchObject({ at: '2026-11-14T10:00:00.000Z', level: 4, message: 'Payment failed' });
    expect(entry.exception).toEqual({
      class: 'App\\Exceptions\\PaymentFailed',
      message: 'Card declined',
      file: `${RELEASE}/app/Payments/Charge.php`,
      line: 31,
      frames: [{ file: `${RELEASE}/app/Http/Controllers/PayController.php`, line: 18, call: null }],
    });
  });

  it('keeps at most 200 lines and 64 KiB of an entry, and the next entry still starts', () => {
    const frames = Array.from({ length: 250 }, (_, i) => `#${i} /app/x.php(${i}): f()`);
    const huge = 'x'.repeat(100 * 1024);
    const { entries } = parse(
      'laravel',
      [ERROR_ENTRY[0], ...frames, huge, INFO_LINE, ''].join('\n'),
      null,
      CTX,
    );
    expect(entries).toHaveLength(1);
    expect(entries[0]!.detail!.split('\n').length).toBeLessThanOrEqual(200);
    expect(entries[0]!.detail!.length).toBeLessThanOrEqual(64 * 1024);
    const long = parse('laravel', [ERROR_ENTRY[0], huge, INFO_LINE, ''].join('\n'), null, CTX);
    expect(long.entries[0]!.detail!.length).toBeLessThanOrEqual(64 * 1024);
  });

  it('reads a continuation line with no entry open as a line of its own', () => {
    const { entries } = parse(
      'laravel',
      '#3 /app/x.php(1): f()\n[2026-11-14 10:00:00] production.INFO: x []\n',
      null,
      CTX,
    );
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ approx: true, message: '#3 /app/x.php(1): f()' });
  });
});

describe('PostgreSQL', () => {
  it('continues an entry with its DETAIL and STATEMENT lines, and with a statement’s tab-indented lines', () => {
    const text = [
      '2026-11-14 11:00:00.123 CET [1234] shop@shop ERROR:  duplicate key value violates unique constraint "users_email_key"',
      '2026-11-14 11:00:00.123 CET [1234] shop@shop DETAIL:  Key (email)=(ada@example.com) already exists.',
      "2026-11-14 11:00:00.123 CET [1234] shop@shop STATEMENT:  INSERT INTO users (email) VALUES ('ada@example.com')",
      '2026-11-14 10:00:01.000 UTC [1] LOG:  statement: SELECT 1,',
      '\t2',
      '',
    ].join('\n');
    const { entries, carry } = parse('postgresql', text, null, CTX);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      at: '2026-11-14T10:00:00.123Z',
      level: 4,
      message: 'duplicate key value violates unique constraint "users_email_key"',
      detail:
        "DETAIL:  Key (email)=(ada@example.com) already exists.\nSTATEMENT:  INSERT INTO users (email) VALUES ('ada@example.com')",
    });
    expect(carry!.entry).toMatchObject({
      at: '2026-11-14T10:00:01.000Z',
      level: 1,
      message: 'statement: SELECT 1,',
      detail: '\t2',
    });
  });

  it('maps FATAL and PANIC to critical, and reads a line without a user', () => {
    const { entries } = parse(
      'postgresql',
      [
        '2026-11-14 10:00:00.000 UTC [77] [unknown]@[unknown] FATAL:  password authentication failed for user "x"',
        '2026-11-14 10:00:01.000 +01 [1] PANIC:  could not write to file',
        '2026-11-14 10:00:02.000 UTC [1] LOG:  database system is ready',
        '',
      ].join('\n'),
      null,
      CTX,
    );
    expect(entries.map((e) => [e.level, e.at])).toEqual([
      [5, '2026-11-14T10:00:00.000Z'],
      [5, '2026-11-14T09:00:01.000Z'],
    ]);
  });
});
