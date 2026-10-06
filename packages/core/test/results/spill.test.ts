import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import path from 'node:path';

import type { CellValue } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { columns, numbered, origin, testStore, type TestStore } from './helpers';

// The spill tier (spec 01 §4.3, §8, §9): results past the memory limits move to a per-process SQLite file.

let t: TestStore | null = null;
afterEach(() => {
  t?.dispose();
  t = null;
});

const KB = 1024;
const open = (limits: Parameters<typeof testStore>[0] = {}) => (t = testStore(limits));
const create = (s: TestStore, names = ['id', 'label']) =>
  s.store.create({ columns: columns(...names), runId: null, statementIndex: null, origin });

describe('moving to the spill tier', () => {
  it('spills a result past the row limit and keeps serving the same rows', async () => {
    const s = open({ memoryRows: 10 });
    const w = create(s);
    await w.append(numbered(0, 8));
    expect(s.store.tierOf(w.id)).toBe('memory');
    await w.append(numbered(8, 25));
    expect(s.store.tierOf(w.id)).toBe('spill');
    await w.append(numbered(25, 40));
    w.complete({ truncated: false });
    expect(s.store.info(w.id)).toMatchObject({ rowCount: 40, complete: true });
    expect(s.store.rows(w.id, 0, 100)).toEqual(numbered(0, 40));
    expect(s.store.rows(w.id, 5, 3)).toEqual(numbered(5, 8));
    expect(s.store.cell(w.id, 30, 1)).toBe('row 30');
    expect(s.store.memoryBytes()).toBe(0);
  });

  it('spills a result past the byte limit', async () => {
    const s = open({ memoryBytes: 64 * KB });
    const w = create(s, ['text']);
    await w.append(Array.from({ length: 100 }, (_, i) => [`${i} ${'x'.repeat(1000)}`]));
    expect(s.store.tierOf(w.id)).toBe('spill');
    expect(s.store.rows(w.id, 99, 1)).toEqual([[`99 ${'x'.repeat(1000)}`]]);
  });

  it('keeps every value kind exact through the spill', async () => {
    const s = open({ memoryRows: 1 });
    const row: CellValue[] = [
      -0,
      NaN,
      { $t: 'bigint', v: '9223372036854775807' },
      { $t: 'decimal', v: '0.10' },
      { $t: 'timestamp', v: '2026-09-30 13:45:00+02', tz: true },
      { $t: 'json', v: '{"a":1}' },
      { $t: 'array', v: [1, { $t: 'date', v: '2026-01-01' }] },
      { $t: 'other', v: '(1,2)', typeName: 'point' },
    ];
    const w = create(
      s,
      row.map((_, i) => `c${i}`),
    );
    await w.append([row, row]);
    expect(s.store.tierOf(w.id)).toBe('spill');
    expect(s.store.rows(w.id, 0, 2)).toEqual([row, row]);
    expect(Object.is(s.store.rows(w.id, 1, 1)[0]?.[0], -0)).toBe(true);
  });

  it('spills the largest memory results first when the store passes its budget', async () => {
    const s = open({ storeBytes: 200 * KB });
    const small = create(s, ['t']);
    const large = create(s, ['t']);
    const medium = create(s, ['t']);
    await small.append([['s'.repeat(5 * KB)]]);
    await large.append([['l'.repeat(70 * KB)]]);
    await medium.append([['m'.repeat(40 * KB)]]);
    expect([s.store.tierOf(small.id), s.store.tierOf(large.id), s.store.tierOf(medium.id)]).toEqual([
      'memory',
      'spill',
      'memory',
    ]);
    expect(s.store.memoryBytes()).toBeLessThanOrEqual(200 * KB);
    expect(s.store.rows(large.id, 0, 1)).toEqual([['l'.repeat(70 * KB)]]);
  });
});

describe('large values in the spill tier', () => {
  it('serves previews in windows and full values from the side table', async () => {
    const s = open({ memoryRows: 1 });
    const text = 't'.repeat(300 * KB);
    const bin: CellValue = { $t: 'bytes', base64: Buffer.alloc(300 * KB, 7).toString('base64') };
    const smallBin: CellValue = { $t: 'bytes', base64: Buffer.alloc(100, 9).toString('base64') };
    const w = create(s, ['id', 't', 'b', 's']);
    await w.append([
      [1, text, bin, smallBin],
      [2, 'short', null, null],
    ]);
    expect(s.store.tierOf(w.id)).toBe('spill');
    const [first, second] = s.store.rows(w.id, 0, 2);
    expect(first?.[1]).toMatchObject({ $t: 'large', kind: 'text', size: 300 * KB });
    expect(first?.[2]).toMatchObject({ $t: 'large', kind: 'binary', size: 300 * KB });
    expect(first?.[3]).toEqual({ $t: 'binary', size: 100, hex: '09'.repeat(64) });
    expect(second).toEqual([2, 'short', null, null]);
    expect(s.store.cell(w.id, 0, 1)).toBe(text);
    expect(s.store.cell(w.id, 0, 2)).toEqual(bin);
    expect(s.store.cell(w.id, 0, 3)).toEqual(smallBin);
    expect(s.store.cell(w.id, 1, 1)).toBe('short');
  });
});

describe('spill files', () => {
  it('creates its directory under tempDir only when a result spills, and removes it on dispose', async () => {
    const s = open({ memoryRows: 1 });
    expect(existsSync(s.tempDir) ? readdirSync(s.tempDir) : []).toEqual([]);
    const w = create(s);
    await w.append(numbered(0, 5));
    const dirs = readdirSync(s.tempDir);
    expect(dirs).toHaveLength(1);
    expect(dirs[0]).toMatch(new RegExp(`^results-${process.pid}-`));
    s.store.dispose();
    expect(readdirSync(s.tempDir)).toEqual([]);
  });

  it('drops a result’s tables on close', async () => {
    const s = open({ memoryRows: 1 });
    const w = create(s);
    await w.append(numbered(0, 5));
    expect(s.store.spillTables()).toHaveLength(2);
    s.store.close([w.id]);
    expect(s.store.spillTables()).toEqual([]);
  });

  it('removes stale spill directories of dead processes at startup, keeping live ones', () => {
    const s = open();
    s.store.dispose();
    const stale = path.join(s.tempDir, 'results-999999999-abc');
    const live = path.join(s.tempDir, `results-${process.pid}-def`);
    const other = path.join(s.tempDir, 'something-else');
    for (const dir of [stale, live, other]) mkdirSync(dir, { recursive: true });
    const again = testStore({}, s.tempDir);
    try {
      expect(existsSync(stale)).toBe(false);
      expect(existsSync(live)).toBe(true);
      expect(existsSync(other)).toBe(true);
    } finally {
      again.dispose();
    }
  });
});

describe('disk full', () => {
  it('marks the result truncated with IO_ERROR, keeps the stored rows, and keeps the store alive', async () => {
    const s = open({ memoryRows: 10, spillBytes: 256 * KB });
    const w = create(s, ['id', 'text']);
    const rows = (from: number, to: number): CellValue[][] =>
      Array.from({ length: to - from }, (_, k) => [from + k, 'x'.repeat(2000)]);
    await w.append(rows(0, 20));
    expect(s.store.tierOf(w.id)).toBe('spill');
    let failure: unknown = null;
    for (let i = 20; i < 2000 && failure === null; i += 20) {
      await w.append(rows(i, i + 20)).catch((e: unknown) => {
        failure = e;
      });
    }
    expect(failure).toMatchObject({ code: 'IO_ERROR' });
    const info = s.store.info(w.id);
    expect(info).toMatchObject({ complete: true, truncated: true });
    expect(info.rowCount).toBeGreaterThanOrEqual(20);
    expect(s.store.rows(w.id, 0, 3)).toEqual(rows(0, 3));
    expect(s.store.rows(w.id, info.rowCount - 1, 1)).toHaveLength(1);
    await expect(w.append(rows(0, 1))).rejects.toMatchObject({ code: 'INVALID_INPUT' });

    const next = create(s, ['id']);
    await next.append([[1]]);
    expect(s.store.rows(next.id, 0, 1)).toEqual([[1]]);
  });

  it('keeps a result in memory, truncated, when moving it to disk fails', async () => {
    const s = open({ memoryRows: 10, spillBytes: 16 * KB });
    const w = create(s, ['id', 'text']);
    const rows = Array.from({ length: 30 }, (_, i): CellValue[] => [i, 'y'.repeat(2000)]);
    await expect(w.append(rows)).rejects.toMatchObject({ code: 'IO_ERROR' });
    expect(s.store.tierOf(w.id)).toBe('memory');
    expect(s.store.info(w.id)).toMatchObject({ rowCount: 30, complete: true, truncated: true });
    expect(s.store.rows(w.id, 29, 1)).toEqual([rows[29]]);
  });
});
