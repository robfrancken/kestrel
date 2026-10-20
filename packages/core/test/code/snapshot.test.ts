import { CODE_SNAPSHOT_LIMITS, type CodeRunEvent, type CodeValueNode } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { createSnapshotRecorder } from '#core/applets/code/snapshot';
import { cutUtf8 } from '#core/applets/code/text';

// Query-lens design §6.1 "Recording": a run's snapshot is at most 1 MB of JSON, keeping statuses, the exception, the
// writes and the result first, then queries, dumps and output.

const bytes = (value: unknown): number => Buffer.byteLength(JSON.stringify(value), 'utf8');
/** What events take of a budget: each one's JSON and its comma. */
const taken = (events: CodeRunEvent[]): number => events.reduce((sum, event) => sum + bytes(event) + 1, 0);
const str = (value: string): CodeValueNode => ({
  type: 'string',
  value,
  length: value.length,
  truncated: false,
});

const started: CodeRunEvent = { type: 'status', code: 'started', detail: '8.3.0' };
const complete: CodeRunEvent = { type: 'status', code: 'complete' };
const writes: CodeRunEvent = {
  type: 'writes',
  items: [{ connection: 'mysql', operation: 'update', table: 'users', statements: 1001, rows: 1001 }],
};
const exception: CodeRunEvent = {
  type: 'exception',
  class: 'RuntimeException',
  message: 'boom',
  code: '0',
  file: 'code://users',
  line: 9,
  trace: [],
  previous: [],
};
const query = (sql: string, timeMs = 1): CodeRunEvent => ({
  type: 'query',
  sql,
  bindings: [1],
  timeMs,
  connection: 'mysql',
});

function record(events: CodeRunEvent[]) {
  const recorder = createSnapshotRecorder();
  for (const event of events) recorder.push(event);
  return recorder.finish();
}

describe('createSnapshotRecorder', () => {
  it('keeps a small run whole, in order, and counts its queries', () => {
    const events: CodeRunEvent[] = [
      started,
      { type: 'output', stream: 'stdout', text: 'a' },
      query('select 1', 1.5),
      { type: 'dump', node: str('x') },
      query('select 2', 2),
      { type: 'result', node: { type: 'int', value: '2' } },
      complete,
    ];
    expect(record(events)).toEqual({
      events,
      truncated: false,
      queries: { count: 2, totalMs: 3.5, truncated: false },
    });
  });

  it('bounds a huge run to 1 MB, keeping statuses, the exception, the writes and the result', () => {
    const result: CodeRunEvent = { type: 'result', node: str('r'.repeat(100_000)) };
    const events: CodeRunEvent[] = [started];
    for (let i = 0; i < 1001; i++) events.push(query(`select ${'x'.repeat(2000)} from t${i}`));
    events.push({ type: 'status', code: 'truncated', detail: 'queries' });
    for (let i = 0; i < 32; i++) events.push({ type: 'output', stream: 'stdout', text: 'o'.repeat(65_536) });
    events.push({ type: 'status', code: 'truncated', detail: 'output' });
    for (let i = 0; i < 6; i++) events.push({ type: 'dump', node: str('d'.repeat(100_000)) });
    events.push(writes, exception, result, complete);
    const snapshot = record(events);

    expect(bytes({ events: snapshot.events, snapshotTruncated: snapshot.truncated })).toBeLessThanOrEqual(
      CODE_SNAPSHOT_LIMITS.bytes,
    );
    expect(snapshot.truncated).toBe(true);
    const kept = (type: CodeRunEvent['type']) => snapshot.events.filter((event) => event.type === type);
    expect(kept('status')).toHaveLength(4);
    expect(kept('writes')).toEqual([writes]);
    expect(kept('exception')).toEqual([exception]);
    expect(kept('result')).toEqual([result]);
    expect(kept('query').length).toBeGreaterThan(0);
    expect(kept('query').length).toBeLessThan(1001);
    expect(taken(kept('dump'))).toBeLessThanOrEqual(CODE_SNAPSHOT_LIMITS.dumpBytes);
    expect(taken(kept('output'))).toBeLessThanOrEqual(CODE_SNAPSHOT_LIMITS.outputBytes);
    expect(snapshot.queries).toEqual({ count: 1001, totalMs: 1001, truncated: true });
    // The original order: every kept event's position in the input grows (cut output is a new object).
    const positions = snapshot.events.map((event) => events.indexOf(event)).filter((at) => at >= 0);
    expect(positions.every((at, i) => i === 0 || at > (positions[i - 1] as number))).toBe(true);
  });

  it('keeps dumps up to their budget, the first ones first', () => {
    const dumps = [1, 2, 3].map((n): CodeRunEvent => ({
      type: 'dump',
      node: str(String(n).repeat(100_000)),
    }));
    const snapshot = record([started, ...dumps, complete]);
    expect(snapshot.events).toEqual([started, dumps[0], dumps[1], complete]);
    expect(snapshot.truncated).toBe(true);
  });

  it('cuts query SQL at 4 KB on a character boundary', () => {
    const sql = `select '${'é'.repeat(3000)}'`;
    const snapshot = record([query(sql)]);
    const kept = snapshot.events[0] as Extract<CodeRunEvent, { type: 'query' }>;
    expect(Buffer.byteLength(kept.sql)).toBeLessThanOrEqual(CODE_SNAPSHOT_LIMITS.querySqlBytes);
    expect(sql.startsWith(kept.sql)).toBe(true);
    expect(snapshot.truncated).toBe(true);
  });

  it('cuts output at its budget and keeps what came first', () => {
    const snapshot = record([
      { type: 'output', stream: 'stdout', text: 'a'.repeat(40_000) },
      { type: 'output', stream: 'stderr', text: 'b'.repeat(40_000) },
      { type: 'output', stream: 'stdout', text: 'c' },
    ]);
    expect(snapshot.events.map((event) => event.type === 'output' && event.stream)).toEqual([
      'stdout',
      'stderr',
    ]);
    expect(taken(snapshot.events)).toBeLessThanOrEqual(CODE_SNAPSHOT_LIMITS.outputBytes);
    expect(snapshot.truncated).toBe(true);
  });

  it('turns a result that alone breaks the budget into a truncated node', () => {
    const node: CodeValueNode = {
      type: 'collection',
      class: 'Illuminate\\Support\\Collection',
      id: 1,
      count: 1,
      truncated: false,
      items: [{ key: 0, value: str('x'.repeat(CODE_SNAPSHOT_LIMITS.bytes)) }],
    };
    const snapshot = record([started, { type: 'result', node }, complete]);
    expect(snapshot.events).toEqual([
      started,
      {
        type: 'result',
        node: { type: 'truncated', reason: 'size', class: 'Illuminate\\Support\\Collection' },
      },
      complete,
    ]);
    expect(snapshot.truncated).toBe(true);
  });

  it('shortens an exception that alone breaks the budget', () => {
    const huge: CodeRunEvent = {
      ...exception,
      message: `SQLSTATE: ${'v'.repeat(CODE_SNAPSHOT_LIMITS.bytes)}`,
      query: { sql: 'insert into t values (?)', bindings: ['v'.repeat(500_000)], connection: 'mysql' },
    };
    const snapshot = record([huge, complete]);
    expect(bytes(snapshot)).toBeLessThanOrEqual(CODE_SNAPSHOT_LIMITS.bytes);
    expect(snapshot.events[0]).toMatchObject({ type: 'exception', query: { bindings: [], altered: true } });
    expect(snapshot.truncated).toBe(true);
  });
});

describe('cutUtf8', () => {
  it('cuts on a character boundary', () => {
    expect(cutUtf8('abc', 5)).toBe('abc');
    expect(cutUtf8('aé', 2)).toBe('a');
    expect(cutUtf8('a😀b', 4)).toBe('a');
    expect(cutUtf8('a😀b', 5)).toBe('a😀');
    expect(cutUtf8('😀', 0)).toBe('');
  });
});
