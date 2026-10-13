import type { CellValue, SuiteError } from '@suite/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { columns, numbered, origin, testStore, type TestStore } from './helpers';

// The result store's memory tier (spec 01 §4.3, 02 §6.3).

let t: TestStore;
beforeEach(() => {
  t = testStore();
});
afterEach(() => t.dispose());

const create = (names = ['id', 'label'], runId: string | null = 'run-1') =>
  t.store.create({ columns: columns(...names), runId, statementIndex: 0, origin });

const KB = 1024;
const notFound = { code: 'NOT_FOUND' } satisfies Partial<SuiteError>;

describe('create, append and info', () => {
  it('creates a writer with a fresh id and an empty, loading result', () => {
    const a = create();
    const b = create();
    expect(a.id).not.toBe(b.id);
    expect(t.store.info(a.id)).toEqual({
      resultId: a.id,
      runId: 'run-1',
      statementIndex: 0,
      columns: columns('id', 'label'),
      rowCount: 0,
      complete: false,
      truncated: false,
      editable: null,
      notEditableReason: null,
    });
  });

  it('counts appended rows', async () => {
    const w = create();
    await w.append(numbered(0, 3));
    await w.append(numbered(3, 5));
    expect(t.store.info(w.id).rowCount).toBe(5);
  });

  it('complete() marks the result complete, with or without truncation', () => {
    const a = create();
    a.complete({ truncated: false });
    expect(t.store.info(a.id)).toMatchObject({ complete: true, truncated: false });
    const b = create();
    b.complete({ truncated: true });
    expect(t.store.info(b.id)).toMatchObject({ complete: true, truncated: true });
  });

  it('fail() ends the result, keeping the rows already stored', async () => {
    const w = create();
    await w.append(numbered(0, 2));
    w.fail({ code: 'QUERY_ERROR', message: 'boom', retryable: false });
    expect(t.store.info(w.id)).toMatchObject({ complete: true, rowCount: 2 });
    expect(t.store.rows(w.id, 0, 10)).toEqual(numbered(0, 2));
  });

  it('rejects appends after the result ended', async () => {
    const w = create();
    w.complete({ truncated: false });
    await expect(w.append(numbered(0, 1))).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('info returns a copy that callers cannot change', () => {
    const w = create();
    t.store.info(w.id).rowCount = 99;
    expect(t.store.info(w.id).rowCount).toBe(0);
  });
});

describe('rows', () => {
  it('returns the requested window', async () => {
    const w = create();
    await w.append(numbered(0, 100));
    expect(t.store.rows(w.id, 10, 3)).toEqual(numbered(10, 13));
    expect(t.store.rows(w.id, 98, 10)).toEqual(numbered(98, 100));
    expect(t.store.rows(w.id, 200, 10)).toEqual([]);
  });

  it('clamps the limit to 5,000 rows', async () => {
    const w = create();
    await w.append(numbered(0, 6000));
    expect(t.store.rows(w.id, 0, 10_000)).toHaveLength(5000);
  });

  it('clamps the window to about 8 MB, but always returns at least one row', async () => {
    const w = create(['big']);
    const cell = 'x'.repeat(200 * KB);
    await w.append(Array.from({ length: 100 }, () => [cell]));
    const window = t.store.rows(w.id, 0, 100);
    expect(window.length).toBeGreaterThan(30);
    expect(window.length).toBeLessThan(45);
    const huge = create(['a', 'b']);
    await huge.append([['y'.repeat(200 * KB), 'z'.repeat(200 * KB)]]);
    expect(t.store.rows(huge.id, 0, 1)).toHaveLength(1);
  });

  it('rejects negative offsets and limits', () => {
    const w = create();
    expect(() => t.store.rows(w.id, -1, 10)).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }));
    expect(() => t.store.rows(w.id, 0, -1)).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }));
  });
});

describe('large values and binary', () => {
  const bigText = 'é'.repeat(140 * KB); // 280 KB in UTF-8
  const bigJson = JSON.stringify({ data: 'j'.repeat(300 * KB) });
  const bytes = (n: number): CellValue => ({
    $t: 'bytes',
    base64: Buffer.alloc(n, 0xab).toString('base64'),
  });

  it('replaces text, json and binary over 256 KB with large previews in windows', async () => {
    const w = create(['t', 'j', 'b']);
    await w.append([[bigText, { $t: 'json', v: bigJson }, bytes(300 * KB)]]);
    const [row] = t.store.rows(w.id, 0, 1);
    expect(row?.[0]).toMatchObject({ $t: 'large', kind: 'text', size: Buffer.byteLength(bigText) });
    expect(row?.[1]).toMatchObject({ $t: 'large', kind: 'json', size: bigJson.length });
    expect(row?.[2]).toMatchObject({ $t: 'large', kind: 'binary', size: 300 * KB });
    const preview = (row?.[0] as { preview: string }).preview;
    expect(bigText.startsWith(preview)).toBe(true);
    expect(preview.length).toBeGreaterThan(0);
    expect(preview.length).toBeLessThanOrEqual(1000);
  });

  it('keeps values up to 256 KB as they are', async () => {
    const w = create(['t']);
    const text = 'a'.repeat(256 * KB);
    await w.append([[text]]);
    expect(t.store.rows(w.id, 0, 1)).toEqual([[text]]);
  });

  it('serves full binary values as `binary` with the first 64 bytes in windows', async () => {
    const w = create(['b']);
    await w.append([[bytes(100)]]);
    expect(t.store.rows(w.id, 0, 1)).toEqual([[{ $t: 'binary', size: 100, hex: 'ab'.repeat(64) }]]);
  });

  it('cell() returns the full value: text, json, and binary as bytes', async () => {
    const w = create(['t', 'j', 'b', 'small']);
    await w.append([[bigText, { $t: 'json', v: bigJson }, bytes(300 * KB), bytes(10)]]);
    expect(t.store.cell(w.id, 0, 0)).toBe(bigText);
    expect(t.store.cell(w.id, 0, 1)).toEqual({ $t: 'json', v: bigJson });
    expect(t.store.cell(w.id, 0, 2)).toEqual(bytes(300 * KB));
    expect(t.store.cell(w.id, 0, 3)).toEqual(bytes(10));
  });

  it('cell() turns a binary preview that holds every byte into bytes', async () => {
    const w = create(['b']);
    await w.append([[{ $t: 'binary', size: 2, hex: 'cafe' }]]);
    expect(t.store.cell(w.id, 0, 0)).toEqual({
      $t: 'bytes',
      base64: Buffer.from('cafe', 'hex').toString('base64'),
    });
  });

  it('cell() rejects positions outside the result', async () => {
    const w = create();
    await w.append(numbered(0, 1));
    expect(() => t.store.cell(w.id, 1, 0)).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }));
    expect(() => t.store.cell(w.id, 0, 2)).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }));
  });
});

describe('setEditable and close', () => {
  it('setEditable updates editable', () => {
    const w = create();
    const editable = {
      table: { connectionId: 'c', database: null, schema: 'main', name: 't', kind: 'table' as const },
      keyColumns: ['id'],
    };
    t.store.setEditable(w.id, editable);
    expect(t.store.info(w.id).editable).toEqual(editable);
    t.store.setEditable(w.id, null);
    expect(t.store.info(w.id).editable).toBeNull();
  });

  it('close() frees the result; later calls are NOT_FOUND', async () => {
    const w = create();
    await w.append(numbered(0, 3));
    t.store.close([w.id]);
    expect(() => t.store.info(w.id)).toThrow(expect.objectContaining(notFound));
    expect(() => t.store.rows(w.id, 0, 1)).toThrow(expect.objectContaining(notFound));
    expect(() => t.store.cell(w.id, 0, 0)).toThrow(expect.objectContaining(notFound));
    expect(() => t.store.setEditable(w.id, null)).toThrow(expect.objectContaining(notFound));
    expect(t.store.memoryBytes()).toBe(0);
    await expect(w.append(numbered(0, 1))).rejects.toMatchObject(notFound);
  });

  it('close() ignores unknown ids', () => {
    expect(() => t.store.close(['nope'])).not.toThrow();
  });

  it('accounts memory per result', async () => {
    const w = create();
    await w.append(numbered(0, 1000));
    expect(t.store.memoryBytes()).toBeGreaterThan(1000 * 10);
  });
});
