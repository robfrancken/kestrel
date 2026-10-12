import type { CellKind, CellValue, FilterCondition, FilterGroup, FilterOperator } from '@suite/contracts';

import { parseCellText, type PasteErrorCode } from '../../../../../shared/edits';

// The filter model (spec 02 §2.6, WP 2.2 item 4): which operators each column kind offers, what value each takes,
// turning typed text into CellValues without losing precision, and quick filters.

const NULLS: FilterOperator[] = ['isNull', 'isNotNull'];
const COMPARE: FilterOperator[] = ['eq', 'neq', 'lt', 'lte', 'gt', 'gte', 'between'];
const LISTS: FilterOperator[] = ['in', 'notIn'];
const TEXT: FilterOperator[] = [
  'eq',
  'neq',
  'contains',
  'notContains',
  'startsWith',
  'endsWith',
  'lt',
  'lte',
  'gt',
  'gte',
  'between',
  'in',
  'notIn',
  'isEmpty',
  'isNotEmpty',
  ...NULLS,
];

const BY_KIND: Record<CellKind, FilterOperator[]> = {
  number: [...COMPARE, ...LISTS, ...NULLS],
  bigint: [...COMPARE, ...LISTS, ...NULLS],
  decimal: [...COMPARE, ...LISTS, ...NULLS],
  boolean: ['isTrue', 'isFalse', 'eq', 'neq', ...NULLS],
  text: TEXT,
  other: TEXT,
  json: ['contains', 'notContains', 'eq', 'neq', ...NULLS],
  binary: NULLS,
  date: [...COMPARE, ...NULLS],
  time: [...COMPARE, ...NULLS],
  timestamp: [...COMPARE, ...NULLS],
  interval: [...COMPARE, ...NULLS],
  uuid: ['eq', 'neq', ...LISTS, ...NULLS],
  array: ['isEmpty', 'isNotEmpty', ...NULLS],
  enum: ['eq', 'neq', ...LISTS, ...NULLS],
};

export function operatorsFor(kind: CellKind): FilterOperator[] {
  return BY_KIND[kind];
}

export type ValueShape = 'none' | 'single' | 'list' | 'range' | 'raw';

export function valueShape(operator: FilterOperator): ValueShape {
  switch (operator) {
    case 'isNull':
    case 'isNotNull':
    case 'isEmpty':
    case 'isNotEmpty':
    case 'isTrue':
    case 'isFalse':
      return 'none';
    case 'in':
    case 'notIn':
      return 'list';
    case 'between':
      return 'range';
    case 'raw':
      return 'raw';
    default:
      return 'single';
  }
}

/** Operators that match text patterns take the text as typed, whatever the column kind. */
const PATTERN = new Set<FilterOperator>(['contains', 'notContains', 'startsWith', 'endsWith']);

export interface FilterColumn {
  kind: CellKind;
  typeName?: string;
  enumValues?: string[] | null;
}

export type ParsedFilterValue = { value: CellValue | CellValue[] | null } | { error: PasteErrorCode };

function one(text: string, operator: FilterOperator, column: FilterColumn): ParsedFilterValue {
  if (PATTERN.has(operator)) return { value: text };
  const parsed = parseCellText(text, { ...column, nullable: true });
  if ('error' in parsed) return parsed;
  const value = parsed.value;
  return typeof value === 'object' && value !== null && '$default' in value ? { value: null } : { value };
}

/** Typed text (a list is comma-separated; a range is two texts) → the condition's value. */
export function parseFilterValue(
  text: string | readonly string[],
  operator: FilterOperator,
  column: FilterColumn,
): ParsedFilterValue {
  const shape = valueShape(operator);
  if (shape === 'none' || shape === 'raw') return { value: null };
  if (shape === 'range' || shape === 'list') {
    const parts =
      typeof text === 'string'
        ? shape === 'list'
          ? text.split(',').map((part) => part.trim())
          : [text, '']
        : [...text];
    const values: CellValue[] = [];
    for (const part of parts) {
      if (shape === 'list' && part === '') continue;
      const parsed = one(part, operator, column);
      if ('error' in parsed) return parsed;
      values.push(parsed.value as CellValue);
    }
    return { value: values };
  }
  return one(typeof text === 'string' ? text : (text[0] ?? ''), operator, column);
}

/** A CellValue as the text a value input shows. */
export function valueText(value: CellValue | undefined): string {
  if (value === null || value === undefined) return '';
  if (typeof value !== 'object') return String(value);
  switch (value.$t) {
    case 'binary':
      return value.hex;
    case 'bytes':
      return value.base64;
    case 'array':
      return value.v.map(valueText).join(', ');
    case 'large':
      return value.preview;
    default:
      return value.v;
  }
}

let ids = 0;
export const filterId = (): string => `f${Date.now().toString(36)}${(ids++).toString(36)}`;

export function emptyFilter(): FilterGroup {
  return { type: 'group', id: filterId(), enabled: true, op: 'and', items: [] };
}

export function newCondition(column: string, kind: CellKind): FilterCondition {
  const operator = operatorsFor(kind)[0] ?? 'eq';
  return { type: 'condition', id: filterId(), enabled: true, column, operator, value: null };
}

export function newRawCondition(): FilterCondition {
  return {
    type: 'condition',
    id: filterId(),
    enabled: true,
    column: null,
    operator: 'raw',
    value: null,
    rawSql: '',
  };
}

export function newGroup(op: 'and' | 'or' = 'or'): FilterGroup {
  return { type: 'group', id: filterId(), enabled: true, op, items: [] };
}

/** Adds `column operator value` to the applied filters, ANDed with what is there. */
export function addQuickFilter(
  filters: FilterGroup | null,
  column: string,
  operator: FilterOperator,
  value: CellValue | CellValue[] | null,
): FilterGroup {
  const condition: FilterCondition = {
    type: 'condition',
    id: filterId(),
    enabled: true,
    column,
    operator,
    value,
  };
  if (!filters) return { ...emptyFilter(), items: [condition] };
  if (filters.op === 'and' && filters.enabled) return { ...filters, items: [...filters.items, condition] };
  return { ...emptyFilter(), items: [filters, condition] };
}

/** A copy where only `id` (and the groups holding it) is enabled: what a condition's own Apply runs. */
export function onlyEnabled(group: FilterGroup, id: string): FilterGroup {
  const holds = (item: FilterGroup | FilterCondition): boolean =>
    item.id === id || (item.type === 'group' && item.items.some(holds));
  const walk = (item: FilterGroup | FilterCondition): FilterGroup | FilterCondition =>
    item.type === 'group'
      ? { ...item, enabled: holds(item), items: item.items.map(walk) }
      : { ...item, enabled: item.id === id };
  return { ...(walk(group) as FilterGroup), enabled: true };
}

/** Finds an item anywhere in the tree. */
export function findItem(group: FilterGroup, id: string): FilterGroup | FilterCondition | null {
  if (group.id === id) return group;
  for (const item of group.items) {
    if (item.id === id) return item;
    if (item.type === 'group') {
      const found = findItem(item, id);
      if (found) return found;
    }
  }
  return null;
}

/** Removes an item anywhere in the tree (in place). */
export function removeItem(group: FilterGroup, id: string): boolean {
  const index = group.items.findIndex((item) => item.id === id);
  if (index >= 0) {
    group.items.splice(index, 1);
    return true;
  }
  return group.items.some((item) => item.type === 'group' && removeItem(item, id));
}
