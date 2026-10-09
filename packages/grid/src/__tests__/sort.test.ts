import type { SortSpec } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { autosizeWidth } from '../header/autosize';
import { moveColumn } from '../header/reorder';
import { resizedWidth } from '../header/resize';
import { nextSort, sortIndicator } from '../header/sort';

// WP 1.9 item 3: the header's pure logic. Sorting cycles asc → desc → none; Shift+click builds a multi-sort.

const asc = (column: string): SortSpec => ({ column, direction: 'asc' });
const desc = (column: string): SortSpec => ({ column, direction: 'desc' });

describe('nextSort', () => {
  it('click cycles one column through asc, desc and none, replacing any other sort', () => {
    expect(nextSort([], 'a', false)).toEqual([asc('a')]);
    expect(nextSort([asc('a')], 'a', false)).toEqual([desc('a')]);
    expect(nextSort([desc('a')], 'a', false)).toEqual([]);
    expect(nextSort([asc('a'), desc('b')], 'c', false)).toEqual([asc('c')]);
    // A column already in a multi-sort cycles from its own direction and becomes the only one.
    expect(nextSort([asc('a'), asc('b')], 'b', false)).toEqual([desc('b')]);
  });

  it('Shift+click adds a column to the multi-sort, then cycles it in place', () => {
    expect(nextSort([asc('a')], 'b', true)).toEqual([asc('a'), asc('b')]);
    expect(nextSort([asc('a'), asc('b')], 'b', true)).toEqual([asc('a'), desc('b')]);
    expect(nextSort([asc('a'), desc('b')], 'b', true)).toEqual([asc('a')]);
    expect(nextSort([asc('a'), desc('b')], 'a', true)).toEqual([desc('a'), desc('b')]);
  });

  it('never mutates the sort it was given', () => {
    const sort = Object.freeze([asc('a')]) as SortSpec[];
    expect(() => nextSort(sort, 'a', true)).not.toThrow();
    expect(sort).toEqual([asc('a')]);
  });
});

describe('sortIndicator', () => {
  it('gives the direction, and the position only in a multi-sort', () => {
    expect(sortIndicator([], 'a')).toBeNull();
    expect(sortIndicator([desc('a')], 'a')).toEqual({ direction: 'desc', position: null });
    expect(sortIndicator([asc('a'), desc('b')], 'b')).toEqual({ direction: 'desc', position: 2 });
  });
});

describe('resizedWidth', () => {
  it('follows the pointer and keeps a minimum width', () => {
    expect(resizedWidth(100, 500, 560)).toBe(160);
    expect(resizedWidth(100, 500, 480)).toBe(80);
    expect(resizedWidth(100, 500, 0)).toBe(40);
    expect(resizedWidth(100, 500, 520.6)).toBe(121);
  });
});

describe('moveColumn', () => {
  it('moves a key before or after another', () => {
    expect(moveColumn(['a', 'b', 'c', 'd'], 'a', 'c', 'after')).toEqual(['b', 'c', 'a', 'd']);
    expect(moveColumn(['a', 'b', 'c', 'd'], 'd', 'b', 'before')).toEqual(['a', 'd', 'b', 'c']);
    expect(moveColumn(['a', 'b', 'c'], 'b', 'b', 'before')).toEqual(['a', 'b', 'c']);
    expect(moveColumn(['a', 'b', 'c'], 'x', 'b', 'before')).toEqual(['a', 'b', 'c']);
  });
});

describe('autosizeWidth', () => {
  // A fixed-pitch measure: 7 px per character.
  const measure = (text: string) => text.length * 7;

  it('fits the widest of the header and the sampled cells, plus padding', () => {
    expect(autosizeWidth('id', ['1', '22', '4444444444'], measure)).toBe(10 * 7 + 24);
    expect(autosizeWidth('a long header name', ['x'], measure)).toBe(18 * 7 + 24);
  });

  it('clamps to a minimum and a maximum', () => {
    expect(autosizeWidth('', [''], measure)).toBe(40);
    expect(autosizeWidth('h', ['x'.repeat(500)], measure)).toBe(600);
  });
});
