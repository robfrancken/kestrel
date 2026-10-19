import type { CodeWrite } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { diffWrites } from '../writes';

// Query-lens design §6.2 "Writes": the two runs' writes summaries side by side, per (connection, table, operation).

function write(
  table: string | null,
  operation: CodeWrite['operation'],
  rows: number | null,
  connection = 'mysql',
): CodeWrite {
  return { connection, operation, table, statements: 1, rows };
}

describe('diffWrites', () => {
  it('pairs the writes of one connection, table and operation, in order of first appearance', () => {
    const updated = write('orders', 'update', 3);
    const inserted = write('orders', 'insert', 1);
    const updatedMore = write('orders', 'update', 5);
    const audited = write('audit_log', 'insert', 1);
    expect(diffWrites([updated, inserted], [audited, updatedMore])).toMatchObject([
      { before: updated, after: updatedMore },
      { before: inserted, after: null },
      { before: null, after: audited },
    ]);
  });

  it('keeps connections, tables and operations apart, a missing table included', () => {
    const writes = [
      write('orders', 'update', 1),
      write('orders', 'update', 1, 'reporting'),
      write('orders', 'delete', 1),
      write(null, 'ddl', null),
      write('null', 'ddl', null),
    ];
    const diff = diffWrites(writes, writes);
    expect(diff.map((row) => row.after)).toEqual(writes);
    expect(new Set(diff.map((row) => row.key)).size).toBe(writes.length);
  });

  it('gives each key the same across runs, so the view can track a row', () => {
    const [first] = diffWrites([write('orders', 'update', 1)], null);
    const [second] = diffWrites(null, [write('orders', 'update', 9)]);
    expect(first?.key).toBe(second?.key);
  });

  it('lets a side whose run had no writes summary contribute nothing', () => {
    const writes = [write('orders', 'update', 3), write('orders', 'insert', 1)];
    expect(diffWrites(null, writes)).toMatchObject(writes.map((after) => ({ before: null, after })));
    expect(diffWrites(writes, null)).toMatchObject(writes.map((before) => ({ before, after: null })));
    expect(diffWrites(null, null)).toEqual([]);
    expect(diffWrites([], [])).toEqual([]);
  });
});
