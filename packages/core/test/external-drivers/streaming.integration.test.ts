import { fakeSql } from '@suite/driver-api';
import { expect, it } from 'vitest';

import { connect, hostedFake, run, until } from './harness';

// WP 5.1 acceptance 3 (PR 6, run alone): a million rows stream from a real driver process to a slow consumer with
// bounded memory on both sides. The protocol's credits keep at most two batches in flight (a third is a violation),
// so neither the core's heap nor the driver's grows with the result: each stays within 64 MB of where it started.

const MB = 1024 * 1024;

it.runIf(process.platform !== 'win32')(
  'streams 1,000,000 rows to a slow consumer in bounded memory on both sides',
  async () => {
    const hosted = await hostedFake({ args: ['--report-heap'] });
    const session = await connect(hosted);
    await run(session, fakeSql.generate({ schema: 'public', name: 'big' }, 1_000_000));
    // The table is in the driver's memory now: its heap counts from here.
    await run(session, "SELECT 'heap-mark'").catch(() => undefined);

    const base = process.memoryUsage().heapUsed;
    let peak = base;
    let rows = 0;
    let batches = 0;
    const sql = await hosted.descriptor.createDialect(session.server).select({
      ref: { connectionId: '', database: 'postgres', schema: 'public', name: 'big', kind: 'table' },
      columns: null,
      filters: null,
      sort: [],
      limit: 1_000_001,
      offset: 0,
    });
    await session.execute(sql, {
      signal: new AbortController().signal,
      batchSize: 1000,
      onColumns: () => undefined,
      onRows: async (batch) => {
        rows += batch.length;
        if (++batches % 50 === 0) peak = Math.max(peak, process.memoryUsage().heapUsed);
        await new Promise((resolve) => setTimeout(resolve, 1));
      },
    });
    expect(rows).toBe(1_000_000);
    expect(peak - base).toBeLessThan(64 * MB);
    expect(hosted.logger.lines.some((line) => line.message.includes('broke the protocol'))).toBe(false);

    await session.close();
    await hosted.host.stop();
    await until(() => hosted.logger.lines.some((line) => JSON.stringify(line).includes('heap: ')));
    const reported = hosted.logger.lines.find((line) => JSON.stringify(line).includes('heap: '));
    const text = (reported?.fields as { line?: string } | undefined)?.line ?? '';
    const child = JSON.parse(text.slice(text.indexOf('{'))) as { base: number; peak: number };
    expect(child.peak - child.base).toBeLessThan(64 * MB);
  },
  120_000,
);
