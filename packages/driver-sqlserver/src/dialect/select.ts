import {
  suiteError,
  type CellValue,
  type FilterCondition,
  type FilterGroup,
  type ObjectRef,
  type SortSpec,
} from '@suite/contracts';

import { literal } from './literals';
import { qualify, quoteIdentifier, stringLiteral } from './quote';

// Browsing queries with filters (spec 02 §2.6 and §7.5, WP 5.3 plan §2.9). T-SQL pages with OFFSET … FETCH, which
// needs an ORDER BY: `(SELECT NULL)` when the grid has no sort. Text matches compare LOWER on both sides, so they are
// case-insensitive under any collation, with `%`, `_`, `[` and `\` escaped: T-SQL's LIKE reads `[…]` as a class.

const COMPARE: Partial<Record<FilterCondition['operator'], string>> = {
  lt: '<',
  lte: '<=',
  gt: '>',
  gte: '>=',
};

const escapeLike = (text: string): string => text.replace(/[\\%_[]/g, (c) => `\\${c}`);

function textOf(value: CellValue | CellValue[] | null): string {
  if (value === null || Array.isArray(value))
    throw suiteError('INVALID_INPUT', 'This filter needs a single value.');
  if (typeof value !== 'object') return String(value);
  return 'v' in value && typeof value.v === 'string' ? value.v : JSON.stringify(value);
}

function valuesOf(value: CellValue | CellValue[] | null): CellValue[] {
  if (!Array.isArray(value)) throw suiteError('INVALID_INPUT', 'This filter needs a list of values.');
  return value;
}

/** `IN (…)`, with a NULL in the list matched by IS NULL; T-SQL has no TRUE or FALSE, so an empty list is `1 = 0`. */
function inList(col: string, values: CellValue[], negate: boolean): string {
  const present = values.filter((v) => v !== null);
  const nulls = present.length < values.length;
  const items = `(${present.map(literal).join(', ')})`;
  if (present.length === 0)
    return nulls ? `${col} IS ${negate ? 'NOT ' : ''}NULL` : negate ? '1 = 1' : '1 = 0';
  if (!negate) return nulls ? `(${col} IN ${items} OR ${col} IS NULL)` : `${col} IN ${items}`;
  return nulls ? `(${col} NOT IN ${items} AND ${col} IS NOT NULL)` : `${col} NOT IN ${items}`;
}

function conditionSql(c: FilterCondition): string | null {
  if (c.operator === 'raw') {
    const raw = c.rawSql?.trim() ?? '';
    return raw === '' ? null : `(${raw})`;
  }
  if (c.column === null) throw suiteError('INVALID_INPUT', `The ${c.operator} filter needs a column.`);
  const col = quoteIdentifier(c.column);
  const like = (pattern: string) => `LOWER(${col}) LIKE LOWER(${stringLiteral(pattern)}) ESCAPE N'\\'`;
  const single = (): CellValue => {
    if (Array.isArray(c.value)) throw suiteError('INVALID_INPUT', 'This filter needs a single value.');
    return c.value;
  };
  switch (c.operator) {
    case 'eq':
      return single() === null ? `${col} IS NULL` : `${col} = ${literal(single())}`;
    case 'neq':
      return single() === null ? `${col} IS NOT NULL` : `${col} <> ${literal(single())}`;
    case 'lt':
    case 'lte':
    case 'gt':
    case 'gte':
      return `${col} ${COMPARE[c.operator] ?? '='} ${literal(single())}`;
    case 'contains':
      return like(`%${escapeLike(textOf(c.value))}%`);
    case 'notContains':
      return `NOT (${like(`%${escapeLike(textOf(c.value))}%`)})`;
    case 'startsWith':
      return like(`${escapeLike(textOf(c.value))}%`);
    case 'endsWith':
      return like(`%${escapeLike(textOf(c.value))}`);
    case 'isNull':
      return `${col} IS NULL`;
    case 'isNotNull':
      return `${col} IS NOT NULL`;
    case 'isEmpty':
      return `${col} = N''`;
    case 'isNotEmpty':
      return `${col} <> N''`;
    case 'in':
    case 'notIn':
      return inList(col, valuesOf(c.value), c.operator === 'notIn');
    case 'between': {
      const values = valuesOf(c.value);
      if (values.length !== 2) throw suiteError('INVALID_INPUT', 'The between filter needs two values.');
      return `${col} BETWEEN ${literal(values[0] ?? null)} AND ${literal(values[1] ?? null)}`;
    }
    case 'isTrue':
      return `${col} = 1`;
    case 'isFalse':
      return `${col} = 0`;
    default:
      throw suiteError('INVALID_INPUT', `Unknown filter operator ${String(c.operator)}.`);
  }
}

/** A group's SQL, or null when nothing in it is enabled; nested groups with several items are parenthesized. */
function groupSql(g: FilterGroup): string | null {
  if (!g.enabled) return null;
  const parts = g.items.flatMap((item) => {
    if (!item.enabled) return [];
    const sql = item.type === 'group' ? groupSql(item) : conditionSql(item);
    if (sql === null) return [];
    return [item.type === 'group' && item.items.filter((i) => i.enabled).length > 1 ? `(${sql})` : sql];
  });
  return parts.length === 0 ? null : parts.join(g.op === 'or' ? ' OR ' : ' AND ');
}

function where(filters: FilterGroup | null): string {
  const sql = filters === null ? null : groupSql(filters);
  return sql === null ? '' : ` WHERE ${sql}`;
}

function count(n: number, what: string): number {
  if (!Number.isSafeInteger(n) || n < 0)
    throw suiteError('INVALID_INPUT', `${what} must be a whole number ≥ 0.`);
  return n;
}

export function selectSql(q: {
  ref: ObjectRef;
  columns: string[] | null;
  filters: FilterGroup | null;
  sort: SortSpec[];
  limit: number;
  offset: number;
}): string {
  const columns =
    q.columns === null || q.columns.length === 0 ? '*' : q.columns.map(quoteIdentifier).join(', ');
  // FETCH takes no 0: the columns alone.
  if (count(q.limit, 'The limit') === 0)
    return `SELECT TOP (0) ${columns} FROM ${qualify(q.ref)}${where(q.filters)}`;
  const order =
    q.sort.length === 0
      ? '(SELECT NULL)'
      : q.sort
          .map((s) => `${quoteIdentifier(s.column)} ${s.direction === 'desc' ? 'DESC' : 'ASC'}`)
          .join(', ');
  return (
    `SELECT ${columns} FROM ${qualify(q.ref)}${where(q.filters)} ORDER BY ${order}` +
    ` OFFSET ${count(q.offset, 'The offset')} ROWS FETCH NEXT ${count(q.limit, 'The limit')} ROWS ONLY`
  );
}

export const countSql = (q: { ref: ObjectRef; filters: FilterGroup | null }): string =>
  `SELECT COUNT_BIG(*) AS [count] FROM ${qualify(q.ref)}${where(q.filters)}`;
