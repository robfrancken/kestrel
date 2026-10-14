import { describe, expect, it } from 'vitest';

import {
  CODE_EVENTS,
  CODE_FAILURE_STATUSES,
  CODE_STATUS_CODES,
  CodeRunEventSchema,
  type CodeRunEvent,
} from '#contracts/index';

// Run-code design §3.4 and §5: one event per framed line.
const events: CodeRunEvent[] = [
  { type: 'output', stream: 'stdout', text: 'hello\n' },
  { type: 'output', stream: 'stderr', text: 'PHP Warning: x' },
  { type: 'dump', node: { type: 'null' } },
  {
    type: 'query',
    sql: 'select * from users where id = ? and active = ?',
    bindings: [1, true, 'x', null],
    timeMs: 0.42,
    connection: 'mysql',
  },
  { type: 'result', node: { type: 'int', value: '42' } },
  {
    type: 'exception',
    class: 'RuntimeException',
    message: 'Boom',
    code: '0',
    file: 'code://users',
    line: 2,
    trace: [
      { file: 'code://users', line: 2, call: 'App\\Models\\User::find', vendor: false },
      { file: '/app/vendor/laravel/framework/x.php', line: 10, call: 'fn', vendor: true },
      { file: null, line: null, call: 'Closure->__invoke', vendor: false },
    ],
    previous: [{ class: 'LogicException', message: 'first', file: null, line: null }],
  },
  { type: 'status', code: 'started', detail: '8.3.12' },
  { type: 'status', code: 'complete' },
];

describe('CodeRunEventSchema', () => {
  it.each(events.map((event) => [event.type, event] as const))('round-trips a %s event', (_type, event) =>
    expect(CodeRunEventSchema.parse(event)).toEqual(event),
  );

  it('rejects an unknown status code, stream or event type', () => {
    expect(CodeRunEventSchema.safeParse({ type: 'status', code: 'exploded' }).success).toBe(false);
    expect(CodeRunEventSchema.safeParse({ type: 'output', stream: 'stdin', text: '' }).success).toBe(false);
    expect(CodeRunEventSchema.safeParse({ type: 'log', text: '' }).success).toBe(false);
  });

  it('rejects a query binding that is not a scalar', () => {
    const query = { type: 'query', sql: 'x', bindings: [{ a: 1 }], timeMs: 1, connection: 'c' };
    expect(CodeRunEventSchema.safeParse(query).success).toBe(false);
  });
});

describe('status codes', () => {
  it('marks exactly the pre-run and boot failures as failures', () => {
    expect([...CODE_FAILURE_STATUSES].sort()).toEqual(
      [
        'phpNotFound',
        'phpTooOld',
        'vendorMissing',
        'dockerNotRunning',
        'serviceNotRunning',
        'sshFailed',
        'bootFailed',
        'targetInvalid',
      ].sort(),
    );
    for (const code of CODE_FAILURE_STATUSES) expect(CODE_STATUS_CODES).toContain(code);
  });
});

describe('CODE_EVENTS', () => {
  it('routes both events to the window that started the run', () => {
    expect(CODE_EVENTS['code.run.event'].routing).toBe('origin');
    expect(CODE_EVENTS['code.run.finished'].routing).toBe('origin');
  });

  it('parses a finished run and rejects an unknown outcome', () => {
    const finished = CODE_EVENTS['code.run.finished'].payload;
    const ok = { runId: 'r1', durationMs: 120, php: { version: '8.3.12' }, outcome: 'ok' };
    expect(finished.parse(ok)).toEqual(ok);
    expect(finished.safeParse({ ...ok, php: null, outcome: 'timeout' }).success).toBe(true);
    expect(finished.safeParse({ ...ok, outcome: 'crashed' }).success).toBe(false);
    expect(finished.safeParse({ ...ok, durationMs: -1 }).success).toBe(false);
  });
});
