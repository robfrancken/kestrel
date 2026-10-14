import type { CellValue, FilterCondition, FilterGroup } from '@suite/contracts';

// The filters foreign-key navigation builds (database 1.x §3.5): only `eq`, `in` and nested `and`/`or` groups,
// never `raw` and never SQL text. Ids only need to be unique inside one filter tree.

let ids = 0;
export const newFilterId = (): string => `fk${Date.now().toString(36)}${(ids++).toString(36)}`;

export const condition = (
  column: string,
  operator: 'eq' | 'in' | 'contains',
  value: CellValue | CellValue[],
): FilterCondition => ({ type: 'condition', id: newFilterId(), enabled: true, column, operator, value });

export const group = (op: 'and' | 'or', items: FilterGroup['items']): FilterGroup => ({
  type: 'group',
  id: newFilterId(),
  enabled: true,
  op,
  items,
});

/** `eq` on each column with the value at the same position, ANDed. */
export const eqAll = (columns: readonly string[], values: readonly CellValue[]): FilterGroup =>
  group(
    'and',
    columns.map((column, i) => condition(column, 'eq', values[i] ?? null)),
  );
