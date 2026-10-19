import type { CellValue } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { column, columns, numbered, origin, testStore, type TestStore } from './helpers';

// results.view and iterate (spec 01 §4.3, 02 §5.11, §6.3).

const BENCH = process.env['SUITE_BENCH'] === '1';

let t: TestStore | null = null;
afterEach(() => {
  t?.dispose();
  t = null;
});

const PEOPLE: CellValue[][] = [
  [1, 'Ada', { $t: 'decimal', v: '10.5' }],
  [2, 'linus', null],
  [3, 'Grace', { $t: 'decimal', v: '9' }],
  [4, 'ada', { $t: 'decimal', v: '100' }],
  [5, '50% off_sale', { $t: 'decimal', v: '9' }],
  [6, null, { $t: 'decimal', v: '-1' }],
];

async function people(limits: Parameters<typeof testStore>[0] = {}) {
  t = testStore(limits);
  const w = t.store.create({
    columns: [column('id', 'number'), column('name'), column('score', 'decimal')],
    runId: 'r',
    statementIndex: 2,
    origin,
    source: { connectionId: 'conn-1', engine: 'mysql', savedAt: '2026-10-01T00:00:00.000Z' },
  });
  await w.append(PEOPLE);
  w.complete({ truncated: false });
  return { store: t.store, id: w.id };
}

const ids = (rows: CellValue[][]) => rows.map((r) => r[0]);

describe('view', () => {
  it('creates a derived, complete result with its own id', async () => {
    const { store, id } = await people();
    const info = await store.view(id, [], null);
    expect(info.resultId).not.toBe(id);
    expect(info).toMatchObject({
      runId: 'r',
      statementIndex: 2,
      rowCount: 6,
      complete: true,
      truncated: false,
    });
    expect(info.columns.map((c) => c.name)).toEqual(['id', 'name', 'score']);
    expect(store.rows(info.resultId, 0, 10)).toEqual(PEOPLE);
  });

  it('keeps where the rows came from, which copied and exported SQL is written for (ROB-107, ROB-112)', async () => {
    const { store, id } = await people();
    const source = { connectionId: 'conn-1', engine: 'mysql', savedAt: '2026-10-01T00:00:00.000Z' };
    expect(store.sourceOf(id)).toEqual(source);
    const info = await store.view(id, [{ column: 'name', direction: 'asc' }], 'a');
    expect(store.sourceOf(info.resultId)).toEqual(source);
    const unknown = store.create({ columns: columns('id'), runId: null, statementIndex: null, origin });
    expect(store.sourceOf(unknown.id)).toBeNull();
  });

  it('sorts numerically, with nulls last ascending and first descending', async () => {
    const { store, id } = await people();
    const asc = await store.view(id, [{ column: 'score', direction: 'asc' }], null);
    expect(ids(store.rows(asc.resultId, 0, 10))).toEqual([6, 3, 5, 1, 4, 2]);
    const desc = await store.view(id, [{ column: 'score', direction: 'desc' }], null);
    expect(ids(store.rows(desc.resultId, 0, 10))).toEqual([2, 4, 1, 3, 5, 6]);
  });

  it('sorts by several columns, keeping source order for ties', async () => {
    const { store, id } = await people();
    const info = await store.view(
      id,
      [
        { column: 'score', direction: 'asc' },
        { column: 'id', direction: 'desc' },
      ],
      null,
    );
    expect(ids(store.rows(info.resultId, 0, 10))).toEqual([6, 5, 3, 1, 4, 2]);
    const tie = await store.view(id, [{ column: 'score', direction: 'asc' }], null);
    expect(ids(store.rows(tie.resultId, 0, 10))).toEqual([6, 3, 5, 1, 4, 2]);
  });

  it('filters by quick text, case-insensitively, across every column', async () => {
    const { store, id } = await people();
    const ada = await store.view(id, [], 'ADA');
    expect(ids(store.rows(ada.resultId, 0, 10))).toEqual([1, 4]);
    const decimal = await store.view(id, [], '10');
    expect(ids(store.rows(decimal.resultId, 0, 10))).toEqual([1, 4]);
  });

  it('treats % and _ in the filter literally', async () => {
    const { store, id } = await people();
    expect((await store.view(id, [], '%')).rowCount).toBe(1);
    expect((await store.view(id, [], 'f_s')).rowCount).toBe(1);
    expect((await store.view(id, [], 'g_ace')).rowCount).toBe(0);
    expect((await store.view(id, [], 'off_sale')).rowCount).toBe(1);
  });

  it('filters and sorts together; an empty filter matches everything', async () => {
    const { store, id } = await people();
    const both = await store.view(id, [{ column: 'name', direction: 'desc' }], 'a');
    expect(ids(store.rows(both.resultId, 0, 10))).toEqual([4, 3, 1, 5]);
    expect((await store.view(id, [], '')).rowCount).toBe(6);
  });

  it('refuses an incomplete source', async () => {
    t = testStore();
    const w = t.store.create({ columns: columns('id', 'label'), runId: null, statementIndex: null, origin });
    await w.append(numbered(0, 3));
    await expect(t.store.view(w.id, [], null)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('refuses unknown sort columns and unknown results', async () => {
    const { store, id } = await people();
    await expect(store.view(id, [{ column: 'nope', direction: 'asc' }], null)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    await expect(store.view('nope', [], null)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('keeps the view when the source closes, and the source when the view closes', async () => {
    const { store, id } = await people();
    const a = await store.view(id, [{ column: 'id', direction: 'desc' }], null);
    const b = await store.view(id, [], 'ada');
    store.close([b.resultId]);
    expect(store.rows(id, 0, 1)).toEqual([PEOPLE[0]]);
    store.close([id]);
    expect(ids(store.rows(a.resultId, 0, 10))).toEqual([6, 5, 4, 3, 2, 1]);
  });

  it('carries full large values into the view', async () => {
    t = testStore();
    const text = 'z'.repeat(300 * 1024);
    const bytes: CellValue = { $t: 'bytes', base64: Buffer.alloc(80, 1).toString('base64') };
    const w = t.store.create({ columns: columns('id', 't', 'b'), runId: null, statementIndex: null, origin });
    await w.append([
      [1, 'small', null],
      [2, text, bytes],
    ]);
    w.complete({ truncated: false });
    const view = await t.store.view(w.id, [{ column: 'id', direction: 'desc' }], null);
    expect(t.store.rows(view.resultId, 0, 1)[0]?.[1]).toMatchObject({ $t: 'large', kind: 'text' });
    expect(t.store.cell(view.resultId, 0, 1)).toBe(text);
    expect(t.store.cell(view.resultId, 0, 2)).toEqual(bytes);
    expect(t.store.cell(view.resultId, 1, 1)).toBe('small');
  });

  it('inherits truncation from the source', async () => {
    t = testStore();
    const w = t.store.create({ columns: columns('id', 'label'), runId: null, statementIndex: null, origin });
    await w.append(numbered(0, 3));
    w.complete({ truncated: true });
    expect((await t.store.view(w.id, [], null)).truncated).toBe(true);
  });
});

describe('iterate', () => {
  async function collect(iterable: AsyncIterable<CellValue[][]>) {
    const batches: CellValue[][][] = [];
    for await (const batch of iterable) batches.push(batch);
    return batches;
  }

  it.each([
    ['memory', {}],
    ['spill', { memoryRows: 5 }],
  ])('yields every row in batches from the %s tier', async (_, limits) => {
    t = testStore(limits);
    const w = t.store.create({ columns: columns('id', 'label'), runId: null, statementIndex: null, origin });
    await w.append(numbered(0, 23));
    w.complete({ truncated: false });
    const batches = await collect(t.store.iterate(w.id, 10));
    expect(batches.map((b) => b.length)).toEqual([10, 10, 3]);
    expect(batches.flat()).toEqual(numbered(0, 23));
  });

  it('yields full values, binary as bytes', async () => {
    t = testStore({ memoryRows: 1 });
    const text = 'q'.repeat(300 * 1024);
    const bytes: CellValue = { $t: 'bytes', base64: Buffer.alloc(100, 2).toString('base64') };
    const w = t.store.create({ columns: columns('t', 'b'), runId: null, statementIndex: null, origin });
    await w.append([
      [text, bytes],
      ['x', null],
    ]);
    w.complete({ truncated: false });
    expect((await collect(t.store.iterate(w.id, 100))).flat()).toEqual([
      [text, bytes],
      ['x', null],
    ]);
  });

  it('rejects a bad batch size and unknown results', () => {
    t = testStore();
    const w = t.store.create({ columns: columns('id'), runId: null, statementIndex: null, origin });
    expect(() => t?.store.iterate(w.id, 0)).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }));
    expect(() => t?.store.iterate('nope', 10)).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
  });

  it('stops with NOT_FOUND when the result closes while iterating', async () => {
    t = testStore();
    const w = t.store.create({ columns: columns('id', 'label'), runId: null, statementIndex: null, origin });
    await w.append(numbered(0, 30));
    w.complete({ truncated: false });
    const it = t.store.iterate(w.id, 10)[Symbol.asyncIterator]();
    await it.next();
    t.store.close([w.id]);
    await expect(it.next()).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe.skipIf(!BENCH)('a 1,000,000-row view (SUITE_BENCH=1)', () => {
  it('sorts in under 5 s', async () => {
    t = testStore();
    const w = t.store.create({
      columns: [column('id', 'number'), column('label')],
      runId: null,
      statementIndex: null,
      origin,
    });
    for (let i = 0; i < 1_000_000; i += 10_000) await w.append(numbered(i, i + 10_000));
    w.complete({ truncated: false });
    const started = performance.now();
    const view = await t.store.view(w.id, [{ column: 'label', direction: 'desc' }], null);
    const ms = performance.now() - started;
    console.info(`[bench] 1,000,000-row view sorted in ${Math.round(ms)} ms`);
    expect(view.rowCount).toBe(1_000_000);
    expect(t.store.rows(view.resultId, 0, 1)).toEqual([[999_999, 'row 999999']]);
    expect(ms).toBeLessThan(5000);
  }, 120_000);
});
