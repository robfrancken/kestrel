import type { DiffItem } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { checkState, initialSelection, groupOf, toggled, treeRows } from '../composables/tree-model';

// The diff tree's model (WP 5.12 §2.7): items grouped by kind, a table's parts under it, tri-state checks, destructive
// items unchecked at first, and a filter that keeps a match's table.

const item = (id: string, kind: DiffItem['kind'], name: string, extra: Partial<DiffItem> = {}): DiffItem => ({
  id,
  kind,
  change: 'changed',
  name,
  parentId: null,
  sourceDdl: null,
  targetDdl: null,
  destructive: false,
  ...extra,
});

const ITEMS: DiffItem[] = [
  item('i1', 'table', 'audit_log', { change: 'added' }),
  item('i2', 'table', 'orders'),
  item('i3', 'column', 'note', { parentId: 'i2', change: 'added' }),
  item('i4', 'column', 'total', { parentId: 'i2', destructive: true }),
  item('i5', 'view', 'order_totals'),
  item('i6', 'table', 'legacy_orders', { change: 'removed', destructive: true }),
  item('i7', 'enum', 'order_status', { destructive: true }),
];

const ids = (rows: ReturnType<typeof treeRows>) => rows.map((r) => `${'  '.repeat(r.level - 1)}${r.id}`);

describe('treeRows', () => {
  it('groups by kind in a fixed order, with a table’s parts under it', () => {
    expect(ids(treeRows(ITEMS))).toEqual([
      'group:table',
      '  i1',
      '  i2',
      '    i3',
      '    i4',
      '  i6',
      'group:view',
      '  i5',
      'group:enum',
      '  i7',
    ]);
  });

  it('covers a group’s items, a table and its parts, or an item alone', () => {
    const rows = treeRows(ITEMS);
    expect(rows.find((r) => r.id === 'group:table')?.covers).toEqual(['i1', 'i2', 'i3', 'i4', 'i6']);
    expect(rows.find((r) => r.id === 'i2')?.covers).toEqual(['i2', 'i3', 'i4']);
    expect(rows.find((r) => r.id === 'i3')?.covers).toEqual(['i3']);
    expect(groupOf(rows, 'i3')?.id).toBe('group:table');
  });

  it('keeps a match and its table, and the groups they are in', () => {
    expect(ids(treeRows(ITEMS, 'NOTE'))).toEqual(['group:table', '  i2', '    i3']);
    expect(ids(treeRows(ITEMS, 'totals'))).toEqual(['group:view', '  i5']);
    expect(treeRows(ITEMS, 'nothing like it')).toEqual([]);
  });
});

describe('selection', () => {
  it('starts with every item checked but the destructive ones', () => {
    expect([...initialSelection(ITEMS)].sort()).toEqual(['i1', 'i2', 'i3', 'i5']);
  });

  it('reads a row as checked, unchecked or mixed', () => {
    const rows = treeRows(ITEMS);
    const checked = initialSelection(ITEMS);
    const state = (id: string) =>
      checkState(
        rows.find((r) => r.id === id)!,
        checked,
      );
    expect(state('i1')).toBe('true');
    expect(state('i6')).toBe('false');
    expect(state('i2')).toBe('mixed');
    expect(state('group:table')).toBe('mixed');
    expect(state('group:view')).toBe('true');
  });

  it('checks everything a row covers, or unchecks it when all was checked', () => {
    const rows = treeRows(ITEMS);
    const orders = rows.find((r) => r.id === 'i2')!;
    const all = toggled(orders, initialSelection(ITEMS));
    expect(['i2', 'i3', 'i4'].every((id) => all.has(id))).toBe(true);
    const none = toggled(orders, all);
    expect(['i2', 'i3', 'i4'].some((id) => none.has(id))).toBe(false);
    expect(none.has('i1')).toBe(true);
  });
});
