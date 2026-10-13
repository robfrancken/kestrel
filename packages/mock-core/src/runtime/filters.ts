import { suiteError, type CellValue, type FilterCondition, type FilterGroup } from '@suite/contracts';

import { textOf } from '../fixtures/engines';

// Filters (spec 02 §2.6) evaluated in JavaScript over fixture rows. Disabled items are ignored; an empty group
// matches everything. LIKE-style operators are case-insensitive and take the value literally.

function comparable(value: CellValue): number | string | null {
  if (value === null) return null;
  if (typeof value === 'number') return value;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'string') return value;
  if (value.$t === 'bigint' || value.$t === 'decimal') return Number(value.v);
  return textOf(value);
}

/** Orders two values; NULLs sort last. */
export function compareCells(a: CellValue, b: CellValue): number {
  const x = comparable(a);
  const y = comparable(b);
  if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
  if (typeof x === 'number' && typeof y === 'number') return x - y;
  const sx = String(x);
  const sy = String(y);
  return sx < sy ? -1 : sx > sy ? 1 : 0;
}

const same = (a: CellValue, b: CellValue): boolean => a !== null && b !== null && compareCells(a, b) === 0;
const list = (value: FilterCondition['value']): CellValue[] =>
  Array.isArray(value) ? value : value === null ? [] : [value];
const scalar = (value: FilterCondition['value']): CellValue =>
  Array.isArray(value) ? (value[0] ?? null) : value;

function test(c: FilterCondition, read: (column: string) => CellValue): boolean {
  if (c.operator === 'raw') {
    throw suiteError('UNSUPPORTED', 'The mock core cannot evaluate raw SQL filters', {
      hint: 'Use the structured operators in mock mode.',
    });
  }
  if (c.column === null) throw suiteError('INVALID_INPUT', `Filter operator ${c.operator} needs a column`);
  const cell = read(c.column);
  const value = scalar(c.value);
  const lower = (v: CellValue): string => textOf(v).toLowerCase();
  const ordered = (ok: (order: number) => boolean): boolean =>
    cell !== null && value !== null && ok(compareCells(cell, value));
  switch (c.operator) {
    case 'eq':
      return value === null ? cell === null : same(cell, value);
    case 'neq':
      return value === null ? cell !== null : cell !== null && !same(cell, value);
    case 'lt':
      return ordered((o) => o < 0);
    case 'lte':
      return ordered((o) => o <= 0);
    case 'gt':
      return ordered((o) => o > 0);
    case 'gte':
      return ordered((o) => o >= 0);
    case 'contains':
      return cell !== null && lower(cell).includes(lower(value));
    case 'notContains':
      return cell !== null && !lower(cell).includes(lower(value));
    case 'startsWith':
      return cell !== null && lower(cell).startsWith(lower(value));
    case 'endsWith':
      return cell !== null && lower(cell).endsWith(lower(value));
    case 'isNull':
      return cell === null;
    case 'isNotNull':
      return cell !== null;
    case 'isEmpty':
      return cell === '';
    case 'isNotEmpty':
      return cell !== null && cell !== '';
    case 'in':
      return list(c.value).some((v) => same(cell, v));
    case 'notIn':
      return cell !== null && !list(c.value).some((v) => same(cell, v));
    case 'between': {
      const [low = null, high = null] = list(c.value);
      return (
        cell !== null &&
        low !== null &&
        high !== null &&
        compareCells(cell, low) >= 0 &&
        compareCells(cell, high) <= 0
      );
    }
    case 'isTrue':
      return cell === true;
    case 'isFalse':
      return cell === false;
  }
}

const counts = (item: FilterCondition | FilterGroup): boolean =>
  item.enabled && (item.type === 'condition' || item.items.some(counts));

/** Whether a row passes the filter. */
export function matches(group: FilterGroup | null, read: (column: string) => CellValue): boolean {
  if (!group?.enabled) return true;
  const items = group.items.filter(counts);
  if (items.length === 0) return true;
  const one = (item: FilterCondition | FilterGroup): boolean =>
    item.type === 'group' ? matches(item, read) : test(item, read);
  return group.op === 'and' ? items.every(one) : items.some(one);
}
