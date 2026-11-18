import { describe, expect, it } from 'vitest';

import { stepWords } from '../words';
import { node } from './fixtures';

// UI-15 (board NebPlan): each step of a plan leads with what it does, in words, from the contract's fields (its
// table, whether it reads the whole table, the engine's condition) rather than the engine's own node name.

const orders = {
  connectionId: 'c1',
  database: 'shop',
  schema: 'public',
  name: 'orders',
  kind: 'table',
} as const;

describe('stepWords', () => {
  it('says a full scan reads every row, and what it keeps', () => {
    expect(stepWords(node('a', { type: 'Seq Scan', relation: orders, fullScan: true }))).toEqual({
      key: 'scanAll',
      params: { table: 'public.orders' },
    });
    expect(
      stepWords(
        node('a', { type: 'Seq Scan', relation: orders, fullScan: true, detail: "(status = 'paid'::text)" }),
      ),
    ).toEqual({ key: 'scanAllKeep', params: { table: 'public.orders', cond: "status = 'paid'" } });
    expect(
      stepWords(
        node('a', { type: 'SCAN', relation: orders, fullScan: true, detail: "Filter: (status = 'paid')" }),
      ),
    ).toEqual({ key: 'scanAllKeep', params: { table: 'public.orders', cond: "status = 'paid'" } });
  });

  it('says an index step looks rows up, naming the condition only when there is one', () => {
    expect(
      stepWords(
        node('a', {
          type: 'Index Scan',
          relation: orders,
          detail: 'orders_pkey',
          extra: { 'Index Cond': '(id = 3)' },
        }),
      ),
    ).toEqual({ key: 'lookupWhere', params: { table: 'public.orders', cond: 'id = 3' } });
    expect(stepWords(node('a', { type: 'SEARCH', relation: orders, detail: 'orders_pkey' }))).toEqual({
      key: 'lookup',
      params: { table: 'public.orders' },
    });
  });

  it('names joins, sorts and groups by their keys, across engines', () => {
    expect(stepWords(node('a', { type: 'Hash Join', detail: '(c.id = o.customer_id)' }))).toEqual({
      key: 'joinOn',
      params: { cond: 'c.id = o.customer_id' },
    });
    expect(stepWords(node('a', { type: 'Nested loop inner join' })).key).toBe('join');
    expect(stepWords(node('a', { type: 'Sort', extra: { 'Sort Key': 'ordered_at DESC' } }))).toEqual({
      key: 'sortBy',
      params: { cond: 'ordered_at DESC' },
    });
    expect(stepWords(node('a', { type: 'USE TEMP B-TREE FOR ORDER BY' })).key).toBe('sort');
    expect(stepWords(node('a', { type: 'HashAggregate', detail: 'status' }))).toEqual({
      key: 'groupBy',
      params: { cond: 'status' },
    });
    expect(stepWords(node('a', { type: 'ModifyTable', relation: orders })).key).toBe('writeIn');
  });

  it('keeps the engine’s name for a step it can’t put in words', () => {
    expect(stepWords(node('a', { type: 'CTE Scan' }))).toEqual({
      key: 'other',
      params: { type: 'CTE Scan' },
    });
    expect(stepWords(node('a', { type: 'Custom', relation: orders, fullScan: false }))).toEqual({
      key: 'read',
      params: { table: 'public.orders' },
    });
  });

  it('cuts a long condition', () => {
    const cond = `a = ${'x'.repeat(200)}`;
    const words = stepWords(node('a', { type: 'Sort', detail: cond }));
    expect(String(words.params.cond).length).toBeLessThanOrEqual(80);
    expect(String(words.params.cond).endsWith('…')).toBe(true);
  });
});
