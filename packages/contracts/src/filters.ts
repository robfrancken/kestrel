import { z } from 'zod';

import { CellValueSchema, type CellValue } from './values';

// Spec 02 §2.6. Disabled conditions and groups are ignored; an empty or fully disabled group produces no WHERE.

export type FilterOperator =
  | 'eq'
  | 'neq'
  | 'lt'
  | 'lte'
  | 'gt'
  | 'gte'
  | 'contains'
  | 'notContains'
  | 'startsWith'
  | 'endsWith' // case-insensitive; LIKE wildcards in the value are escaped
  | 'isNull'
  | 'isNotNull'
  | 'isEmpty'
  | 'isNotEmpty'
  | 'in'
  | 'notIn' // value: CellValue[]
  | 'between' // value: [low, high]
  | 'isTrue'
  | 'isFalse'
  | 'raw'; // rawSql inserted verbatim inside parentheses

export interface FilterCondition {
  type: 'condition';
  id: string;
  enabled: boolean;
  column: string | null; // null only for 'raw'
  operator: FilterOperator;
  value: CellValue | CellValue[] | null;
  rawSql?: string;
}

export interface FilterGroup {
  type: 'group';
  id: string;
  enabled: boolean;
  op: 'and' | 'or';
  items: (FilterCondition | FilterGroup)[];
}

export interface SortSpec {
  column: string;
  direction: 'asc' | 'desc';
}

export const FilterOperatorSchema = z.enum([
  'eq',
  'neq',
  'lt',
  'lte',
  'gt',
  'gte',
  'contains',
  'notContains',
  'startsWith',
  'endsWith',
  'isNull',
  'isNotNull',
  'isEmpty',
  'isNotEmpty',
  'in',
  'notIn',
  'between',
  'isTrue',
  'isFalse',
  'raw',
]);

export const FilterConditionSchema = z.object({
  type: z.literal('condition'),
  id: z.string(),
  enabled: z.boolean(),
  column: z.string().nullable(),
  operator: FilterOperatorSchema,
  value: z.union([CellValueSchema, z.array(CellValueSchema)]).nullable(),
  rawSql: z.string().optional(),
});

export const FilterGroupSchema = z.object({
  type: z.literal('group'),
  id: z.string(),
  enabled: z.boolean(),
  op: z.enum(['and', 'or']),
  // A getter makes the group recursive (zod 4).
  get items(): z.ZodArray<z.ZodUnion<[typeof FilterConditionSchema, typeof FilterGroupSchema]>> {
    return z.array(z.union([FilterConditionSchema, FilterGroupSchema]));
  },
});

export const SortSpecSchema = z.object({ column: z.string(), direction: z.enum(['asc', 'desc']) });
