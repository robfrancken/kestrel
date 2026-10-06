import type { CellKind } from '@suite/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createSyntheticSource } from '../../dev/synthetic-source';

const ALL_KINDS: CellKind[] = [
  'number',
  'bigint',
  'decimal',
  'boolean',
  'text',
  'json',
  'binary',
  'date',
  'time',
  'timestamp',
  'interval',
  'uuid',
  'array',
  'enum',
  'other',
];

describe('the synthetic RowSource (demo harness, WP 1.9 item 12)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('reports 1,000,000 rows and 20 columns covering every CellKind', () => {
    const source = createSyntheticSource();
    expect(source.rowCount.value).toBe(1_000_000);
    expect(source.complete.value).toBe(true);
    expect(source.columns.value).toHaveLength(20);
    const kinds = new Set(source.columns.value.map((column) => column.kind));
    for (const kind of ALL_KINDS) expect(kinds).toContain(kind);
    expect(new Set(source.columns.value.map((column) => column.key)).size).toBe(20);
  });

  it('returns undefined for rows it has not fetched yet', () => {
    const source = createSyntheticSource();
    expect(source.getRow(0)).toBeUndefined();
    expect(source.getRow(999_999)).toBeUndefined();
  });

  it('fills rows after the simulated latency and bumps version', async () => {
    const source = createSyntheticSource({ latencyMs: 40 });
    const before = source.version.value;
    const done = source.ensureRange(100, 150);
    await vi.advanceTimersByTimeAsync(39);
    expect(source.getRow(100)).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    await done;
    expect(source.version.value).toBeGreaterThan(before);
    expect(source.getRow(100)).toHaveLength(20);
    expect(source.getRow(149)).toHaveLength(20);
    expect(source.getRow(150)).toBeUndefined();
  });

  it('clamps ranges to the row count and does not refetch cached rows', async () => {
    const source = createSyntheticSource({ rows: 10, latencyMs: 0 });
    await source.ensureRange(5, 50);
    expect(source.getRow(9)).toBeDefined();
    const version = source.version.value;
    await source.ensureRange(5, 10);
    expect(source.version.value).toBe(version);
  });

  it('is deterministic for a given row and seed', async () => {
    const a = createSyntheticSource({ latencyMs: 0, seed: 7 });
    const b = createSyntheticSource({ latencyMs: 0, seed: 7 });
    const c = createSyntheticSource({ latencyMs: 0, seed: 8 });
    await Promise.all([a.ensureRange(500, 520), b.ensureRange(510, 512), c.ensureRange(510, 511)]);
    expect(a.getRow(510)).toEqual(b.getRow(510));
    expect(a.getRow(510)).not.toEqual(c.getRow(510));
  });

  it('produces every CellValue variant, NULL and the empty string somewhere in the first rows', async () => {
    const source = createSyntheticSource({ latencyMs: 0 });
    await source.ensureRange(0, 200);
    const tags = new Set<string>();
    let sawNull = false;
    let sawEmpty = false;
    for (let row = 0; row < 200; row++) {
      for (const value of source.getRow(row) ?? []) {
        if (value === null) sawNull = true;
        else if (value === '') sawEmpty = true;
        else if (typeof value === 'object') tags.add(value.$t);
        else tags.add(typeof value);
      }
    }
    expect(sawNull).toBe(true);
    expect(sawEmpty).toBe(true);
    for (const tag of [
      'number',
      'string',
      'boolean',
      'bigint',
      'decimal',
      'date',
      'time',
      'timestamp',
      'interval',
      'json',
      'binary',
      'array',
      'large',
      'other',
    ]) {
      expect(tags).toContain(tag);
    }
  });

  it('keeps its cache bounded, so scrolling the whole dataset does not grow memory', async () => {
    const source = createSyntheticSource({ latencyMs: 0, cacheRows: 1_000 });
    for (let start = 0; start < 5_000; start += 500) await source.ensureRange(start, start + 500);
    expect(source.cachedRowCount()).toBeLessThanOrEqual(1_000);
    expect(source.getRow(0)).toBeUndefined();
    expect(source.getRow(4_999)).toBeDefined();
  });
});
