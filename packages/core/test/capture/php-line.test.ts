import { describe, expect, it } from 'vitest';

import {
  parseSpoolLine,
  readSpool,
  SPOOL_LINE_MAX_BYTES,
  SPOOL_LINES_PER_READ,
  type SpoolLine,
} from '#core/capture/php/line';

// Capture and snapshot design §3.2 and §4.3 (WP 13.20c): a spool line is untrusted (the site's own code runs in the
// process that writes it), so only a framed line under its cap that matches the strict schema is a record.

const sampleLine = (patch: Partial<SpoolLine> = {}): SpoolLine => ({
  v: 1,
  requestId: 'r_0191f0a0b1c27abc8def0123456789ab',
  shared: false,
  method: 'GET',
  path: '/orders',
  startedAt: '2026-10-28T09:00:00.000Z',
  ms: 12.5,
  memoryPeakBytes: 4_194_304,
  status: 200,
  route: { name: 'orders.index', uri: '/orders' },
  queries: [
    {
      sql: 'select * from orders where id = ?',
      bindings: [1],
      timeMs: 0.4,
      connection: 'mysql',
      origin: { file: 'app/Http/Controllers/OrderController.php', line: 12 },
      driver: 'mysql',
      database: 'shop',
      rows: null,
      altered: false,
    },
  ],
  logs: [
    { level: 'info', message: 'Listed', context: '{"n":1}', channel: null, at: '2026-10-28T09:00:00.010Z' },
  ],
  exceptions: [],
  mail: [],
  jobs: [],
  truncated: { queries: false, logs: false, exceptions: false, mail: false, jobs: false },
  ...patch,
});

const framed = (value: unknown) => `\u001e${JSON.stringify(value)}`;

describe('parseSpoolLine', () => {
  it('reads a framed record', () => {
    expect(parseSpoolLine(framed(sampleLine()))).toEqual(sampleLine());
    expect(
      parseSpoolLine(framed(sampleLine({ requestId: 'a_0191f0a0b1c27abc8def0123456789ab' }))),
    ).not.toBeNull();
  });

  it('drops a line without its separator, that isn’t JSON, or is past the cap', () => {
    expect(parseSpoolLine(JSON.stringify(sampleLine()))).toBeNull();
    expect(parseSpoolLine('\u001e{not json')).toBeNull();
    const huge = sampleLine({ path: '/' }) as unknown as Record<string, unknown>;
    huge['logs'] = [];
    const padding = 'x'.repeat(SPOOL_LINE_MAX_BYTES);
    expect(parseSpoolLine(framed({ ...huge, path: padding }))).toBeNull();
  });

  it('drops a record with a key it doesn’t know, a bad request id, or past a cap', () => {
    expect(parseSpoolLine(framed({ ...sampleLine(), cookie: 'session=abc' }))).toBeNull();
    const query = sampleLine().queries[0]!;
    expect(
      parseSpoolLine(framed(sampleLine({ queries: [{ ...query, password: 'x' } as typeof query] }))),
    ).toBeNull();
    expect(parseSpoolLine(framed(sampleLine({ requestId: 'r_../../etc' })))).toBeNull();
    expect(
      parseSpoolLine(framed(sampleLine({ queries: Array.from({ length: 1001 }, () => query) }))),
    ).toBeNull();
    expect(parseSpoolLine(framed(sampleLine({ status: 99 })))).toBeNull();
  });
});

describe('readSpool', () => {
  it('parses at most its cap of lines a read, and counts the rest as dropped without reading them', () => {
    // Review of #359, item 6: a junk spool can't stall the core.
    const lines = Array.from({ length: SPOOL_LINES_PER_READ + 500 }, () => framed(sampleLine()));
    const read = readSpool(`${lines.join('\n')}\n`);
    expect(read.records).toHaveLength(SPOOL_LINES_PER_READ);
    expect(read.dropped).toBe(500);
  });

  it('reads each complete line, counts the ones dropped, and leaves a line still being written', () => {
    const text = `${framed(sampleLine())}\n garbage\n${framed(sampleLine({ path: '/b' }))}\n${framed(sampleLine()).slice(0, 20)}`;
    const read = readSpool(text);
    expect(read.records.map((record) => record.path)).toEqual(['/orders', '/b']);
    expect(read.dropped).toBe(1);
    expect(read.rest).toBe(framed(sampleLine()).slice(0, 20));
  });
});
