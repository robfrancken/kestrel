import type { ServerProcess } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { sessionRows, type SessionSort } from '../composables/tree';

// The blocking chains as a tree (WP 5.10 plan §2.9): a blocked session under its first listed blocker, every session
// once, never in a loop.

const process = (id: string, overrides: Partial<ServerProcess> = {}): ServerProcess => ({
  id,
  user: 'shop_app',
  database: 'shop',
  clientAddress: null,
  applicationName: null,
  state: 'active',
  query: null,
  queryTruncated: false,
  backendStartedAt: null,
  queryStartedAt: null,
  durationMs: 1000,
  wait: null,
  blockedBy: [],
  background: false,
  own: false,
  ...overrides,
});

const byDuration: SessionSort = { column: 'duration', direction: 'desc' };
const shape = (rows: ReturnType<typeof sessionRows>) =>
  rows.map((row) => `${'  '.repeat(row.depth)}${row.process.id}`);

describe('sessionRows', () => {
  it('puts a blocked session under its first blocker', () => {
    const rows = sessionRows(
      [
        process('1'),
        process('2', { blockedBy: ['1'], state: 'waiting' }),
        process('3', { blockedBy: ['2'] }),
      ],
      { sort: byDuration, collapsed: new Set() },
    );
    expect(shape(rows)).toEqual(['1', '  2', '    3']);
    expect(rows[0]).toMatchObject({ hasChildren: true, expanded: true });
    expect(rows[2]).toMatchObject({ hasChildren: false });
  });

  it('names its other blockers', () => {
    const rows = sessionRows([process('1'), process('4'), process('2', { blockedBy: ['1', '4'] })], {
      sort: byDuration,
      collapsed: new Set(),
    });
    expect(rows.find((row) => row.process.id === '2')).toMatchObject({ depth: 1, alsoBlockedBy: ['4'] });
  });

  it('keeps a session whose blocker is not listed at the top, naming it', () => {
    const rows = sessionRows([process('2', { blockedBy: ['99'] })], {
      sort: byDuration,
      collapsed: new Set(),
    });
    expect(rows).toMatchObject([{ depth: 0, missingBlockers: ['99'] }]);
  });

  it('breaks a cycle, showing each session once', () => {
    const rows = sessionRows([process('1', { blockedBy: ['2'] }), process('2', { blockedBy: ['1'] })], {
      sort: { column: 'id', direction: 'asc' },
      collapsed: new Set(),
    });
    expect(rows.map((row) => row.process.id).sort()).toEqual(['1', '2']);
    expect(rows.filter((row) => row.depth === 0)).toHaveLength(1);
  });

  it('sorts siblings, keeping the shape', () => {
    const rows = sessionRows(
      [
        process('1', { durationMs: 10 }),
        process('2', { durationMs: 50 }),
        process('3', { blockedBy: ['1'], durationMs: 1 }),
        process('4', { blockedBy: ['1'], durationMs: 9 }),
      ],
      { sort: byDuration, collapsed: new Set() },
    );
    expect(shape(rows)).toEqual(['2', '1', '  4', '  3']);
    const ascending = sessionRows(
      [process('10', { user: 'b' }), process('9', { user: 'a' }), process('11', { user: null })],
      { sort: { column: 'user', direction: 'asc' }, collapsed: new Set() },
    );
    expect(shape(ascending)).toEqual(['9', '10', '11']);
  });

  it('a collapsed blocker hides its chain', () => {
    const rows = sessionRows(
      [process('1'), process('2', { blockedBy: ['1'] }), process('3', { blockedBy: ['2'] })],
      {
        sort: byDuration,
        collapsed: new Set(['1']),
      },
    );
    expect(shape(rows)).toEqual(['1']);
    expect(rows[0]).toMatchObject({ hasChildren: true, expanded: false });
  });
});
