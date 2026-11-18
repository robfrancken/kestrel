import { describe, expect, it } from 'vitest';

import { byNodeType, byTable } from '../stats';
import { analyzedPlan, node, plan } from './fixtures';

// WP 5.9 plan Task F2b: the plan's statistics, per step type and per table, as pgAdmin shows them.

describe('byNodeType', () => {
  it('counts each step type with its self time and share, the slowest first', () => {
    const stats = byNodeType(analyzedPlan());
    expect(stats.map((s) => s.type)).toEqual(['Index Scan', 'Seq Scan', 'Nested Loop', 'Sort']);
    const scan = stats.find((s) => s.type === 'Seq Scan');
    expect(scan?.count).toBe(1);
    expect(scan?.selfMs).toBeCloseTo(22.4);
    expect(scan?.share).toBeCloseTo(22.4 / 61.2);
    expect(stats.reduce((sum, s) => sum + s.share, 0)).toBeCloseTo(1);
  });

  it('adds up steps of the same type, and sorts by count without ANALYZE', () => {
    const stats = byNodeType(
      plan(
        node('a', { type: 'Append', totalCost: 30 }, [
          node('b', { type: 'Seq Scan', totalCost: 10 }),
          node('c', { type: 'Seq Scan', totalCost: 10 }),
        ]),
      ),
    );
    expect(stats.map((s) => [s.type, s.count, s.selfMs])).toEqual([
      ['Seq Scan', 2, null],
      ['Append', 1, null],
    ]);
    // Without times, shares are of the cost.
    expect(stats[0]?.share).toBeCloseTo(20 / 30);
  });
});

describe('byTable', () => {
  it('lists each table with its scans, full scans, self time and rows read', () => {
    const stats = byTable(analyzedPlan());
    expect(stats).toHaveLength(1);
    expect(stats[0]).toMatchObject({
      relation: { name: 'orders', schema: 'public' },
      scans: 1,
      fullScans: 1,
      rows: 48_000,
    });
    expect(stats[0]?.selfMs).toBeCloseTo(22.4);
  });

  it('groups scans of one table, rows per loop times loops, and sorts by self time, then scans', () => {
    const orders = {
      connectionId: 'c',
      database: 'shop',
      schema: 'public',
      name: 'orders',
      kind: 'table',
    } as const;
    const users = { ...orders, name: 'users' };
    const stats = byTable(
      plan(
        node('a', { actualTimeMs: 10 }, [
          node('b', { relation: orders, actualTimeMs: 1, actualRows: 5, loops: 3, fullScan: false }),
          node('c', { relation: orders, actualTimeMs: 1, actualRows: 2, loops: 1, fullScan: true }),
          node('d', { relation: users, actualTimeMs: 6, actualRows: 1, loops: 1 }),
        ]),
        { analyzed: true },
      ),
    );
    expect(stats.map((s) => [s.relation.name, s.scans, s.fullScans, s.rows])).toEqual([
      ['users', 1, 0, 1],
      ['orders', 2, 1, 17],
    ]);
  });
});
