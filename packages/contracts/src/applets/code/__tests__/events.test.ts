import { describe, expect, it } from 'vitest';

import {
  CODE_EVENTS,
  CODE_FAILURE_STATUSES,
  CODE_STATUS_CODES,
  CODE_WRITE_OPERATIONS,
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

// Query-lens design §3.2, §5.4 and §7: the lens's query facts, the failing query and the writes summary.
describe('query lens events', () => {
  const c1Query = events[3];
  const fullQuery = {
    type: 'query',
    sql: 'update orders set paid = ? where id = ?',
    bindings: [true, 7],
    timeMs: 1.5,
    connection: 'mysql',
    origin: { file: 'app/Models/Order.php', line: 42 },
    scratchpadLine: 3,
    driver: 'mysql',
    database: 'shop',
    rows: 1,
    altered: false,
  };
  const failing = {
    type: 'exception',
    class: 'Illuminate\\Database\\QueryException',
    message: 'SQLSTATE[42S02]: Base table or view not found',
    code: '42S02',
    file: 'code://users',
    line: 1,
    trace: [],
    previous: [],
    query: {
      sql: 'select * from userz where id = ?',
      bindings: [1],
      connection: 'mysql',
      driver: 'mysql',
      database: null,
      altered: true,
    },
  };
  const writes = {
    type: 'writes',
    items: [
      { connection: 'mysql', operation: 'update', table: 'shop.orders', statements: 2, rows: 3 },
      { connection: 'pgsql', operation: 'ddl', table: null, statements: 1, rows: null },
    ],
  };

  it('still parses a run-code query event and an exception without a query', () => {
    expect(CodeRunEventSchema.parse(c1Query)).toEqual(c1Query);
    expect(CodeRunEventSchema.parse(events[5])).toEqual(events[5]);
  });

  it('parses a query event with every new field, and null origin, line, database and rows', () => {
    expect(CodeRunEventSchema.parse(fullQuery)).toEqual(fullQuery);
    const unknown = { ...fullQuery, origin: null, scratchpadLine: null, database: null, rows: null };
    expect(CodeRunEventSchema.parse(unknown)).toEqual(unknown);
    const scratchpad = { ...fullQuery, origin: { file: 'code://users', line: 1 } };
    expect(CodeRunEventSchema.parse(scratchpad)).toEqual(scratchpad);
  });

  it('rejects line 0 in an origin or the scratchpad, and negative rows', () => {
    for (const bad of [
      { origin: { file: 'code://users', line: 0 } },
      { scratchpadLine: 0 },
      { rows: -1 },
      { rows: 1.5 },
    ])
      expect(CodeRunEventSchema.safeParse({ ...fullQuery, ...bad }).success, JSON.stringify(bad)).toBe(false);
  });

  it('parses an exception with the query that failed (hand-off #2)', () => {
    expect(CodeRunEventSchema.parse(failing)).toEqual(failing);
    const bad = { ...failing, query: { ...failing.query, bindings: [[1]] } };
    expect(CodeRunEventSchema.safeParse(bad).success).toBe(false);
  });

  it('parses a writes event and rejects an unknown operation, no statements and negative rows', () => {
    expect(CodeRunEventSchema.parse(writes)).toEqual(writes);
    expect(CodeRunEventSchema.parse({ type: 'writes', items: [] })).toEqual({ type: 'writes', items: [] });
    const item = writes.items[0]!;
    for (const bad of [{ operation: 'merge' }, { statements: 0 }, { rows: -1 }])
      expect(
        CodeRunEventSchema.safeParse({ type: 'writes', items: [{ ...item, ...bad }] }).success,
        JSON.stringify(bad),
      ).toBe(false);
    expect(CODE_WRITE_OPERATIONS).toEqual(['insert', 'update', 'delete', 'truncate', 'ddl', 'other']);
  });
});

describe('status codes', () => {
  it('marks exactly the pre-run and boot failures, and the three failures of the safety levels, as failures', () => {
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
        // 2.77.0: Lerd's container can't reach the folder.
        'folderUnreachable',
        // Query-lens design §7.
        'readOnlyUnavailable',
        'applyMismatch',
        'applyFailed',
      ].sort(),
    );
    for (const code of CODE_FAILURE_STATUSES) expect(CODE_STATUS_CODES).toContain(code);
  });

  it('adds the statuses of the safety levels after the run-code ones (query-lens design §7)', () => {
    expect(CODE_STATUS_CODES.slice(-7)).toEqual([
      'readOnlyBlocked',
      'readOnlyUnavailable',
      'statementBlocked',
      'protectionLost',
      'applied',
      'applyMismatch',
      'applyFailed',
    ]);
    expect(CODE_STATUS_CODES.indexOf('complete')).toBe(CODE_STATUS_CODES.length - 8);
    expect(
      CodeRunEventSchema.parse({ type: 'status', code: 'statementBlocked', detail: 'CREATE TABLE' }),
    ).toEqual({
      type: 'status',
      code: 'statementBlocked',
      detail: 'CREATE TABLE',
    });
    expect(CodeRunEventSchema.parse({ type: 'status', code: 'applied', detail: 'mysql,pgsql' })).toEqual({
      type: 'status',
      code: 'applied',
      detail: 'mysql,pgsql',
    });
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

  // 2.83.0 (hunt 7, call 3): the PHP process's exit status, optional for a core before 2.83.0.
  it("parses a finished run's exit status, null when it can't be told, and none from an older core", () => {
    const finished = CODE_EVENTS['code.run.finished'].payload;
    const ok = { runId: 'r1', durationMs: 120, php: { version: '8.3.12' }, outcome: 'ok' };
    expect(finished.parse({ ...ok, exitCode: 3 })).toEqual({ ...ok, exitCode: 3 });
    expect(finished.parse({ ...ok, exitCode: null })).toEqual({ ...ok, exitCode: null });
    expect(finished.parse(ok)).toEqual(ok);
    for (const bad of [1.5, '3'])
      expect(finished.safeParse({ ...ok, exitCode: bad }).success, String(bad)).toBe(false);
  });
});
