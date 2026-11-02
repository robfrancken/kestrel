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

// Browsing queries and their filters (WP 5.5 plan §2.13). Text matches compare `toString(col)` with ILIKE, `%`, `_` and
// `\` escaped by a backslash, ClickHouse's LIKE escape. A page without a sort reads with `max_threads = 1`, so pages
// follow one storage order (a merge between two pages can still move rows).

const COMPARE = { eq: '=', neq: '<>', lt: '<', lte: '<=', gt: '>', gte: '>=' } as const;

const escapeLike = (text: string): string => text.replace(/[\\%_]/g, (char) => `\\${char}`);

function one(value: FilterCondition['value']): CellValue {
  if (Array.isArray(value)) throw suiteError('INVALID_INPUT', 'This filter needs a single value.');
  return value;
}

function listOf(value: FilterCondition['value'], length?: number): CellValue[] {
  if (!Array.isArray(value) || (length !== undefined && value.length !== length))
    throw suiteError(
      'INVALID_INPUT',
      length === 2 ? 'This filter needs two values.' : 'This filter needs a list of values.',
    );
  return value;
}

function textOf(value: FilterCondition['value']): string {
  const single = one(value);
  if (single === null) throw suiteError('INVALID_INPUT', 'This filter needs a value.');
  if (typeof single !== 'object') return String(single);
  return 'v' in single && typeof single.v === 'string' ? single.v : JSON.stringify(single);
}

function conditionSql(c: FilterCondition): string | null {
  if (c.operator === 'raw') {
    const raw = c.rawSql?.trim() ?? '';
    return raw === '' ? null : `(${raw})`;
  }
  if (c.column === null) throw suiteError('INVALID_INPUT', `The ${c.operator} filter needs a column.`);
  const col = quoteIdentifier(c.column);
  const like = (pattern: string) => `toString(${col}) ILIKE ${stringLiteral(pattern)}`;
  switch (c.operator) {
    case 'eq':
    case 'neq': {
      const value = one(c.value);
      if (value === null) return `${col} ${c.operator === 'eq' ? 'IS' : 'IS NOT'} NULL`;
      return `${col} ${COMPARE[c.operator]} ${literal(value)}`;
    }
    case 'lt':
    case 'lte':
    case 'gt':
    case 'gte':
      return `${col} ${COMPARE[c.operator]} ${literal(one(c.value))}`;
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
      return `empty(${col})`;
    case 'isNotEmpty':
      return `notEmpty(${col})`;
    case 'in':
    case 'notIn': {
      const items = listOf(c.value);
      if (items.length === 0) return c.operator === 'in' ? 'false' : 'true';
      const list = `(${items.map(literal).join(', ')})`;
      // A NULL is never in a list, nor out of one.
      return c.operator === 'in' ? `${col} IN ${list}` : `(${col} NOT IN ${list} AND ${col} IS NOT NULL)`;
    }
    case 'between': {
      const [low = null, high = null] = listOf(c.value, 2);
      return `${col} BETWEEN ${literal(low)} AND ${literal(high)}`;
    }
    case 'isTrue':
      return `${col} = true`;
    case 'isFalse':
      return `${col} = false`;
    default:
      throw suiteError('INVALID_INPUT', `Unknown filter operator ${String(c.operator)}.`);
  }
}

/** A group's SQL, or null when nothing in it is enabled. Nested groups of more than one part are parenthesized. */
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

const whereOf = (filters: FilterGroup | null): string => {
  const sql = filters === null ? null : groupSql(filters);
  return sql === null ? '' : ` WHERE ${sql}`;
};

function whole(n: number, what: string): number {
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
  const order = q.sort.map((s) => `${quoteIdentifier(s.column)} ${s.direction === 'desc' ? 'DESC' : 'ASC'}`);
  return (
    `SELECT ${columns} FROM ${qualify(q.ref)}${whereOf(q.filters)}` +
    (order.length === 0 ? '' : ` ORDER BY ${order.join(', ')}`) +
    ` LIMIT ${whole(q.limit, 'The limit')} OFFSET ${whole(q.offset, 'The offset')}` +
    (order.length === 0 ? ' SETTINGS max_threads = 1' : '')
  );
}

export const countSql = (q: { ref: ObjectRef; filters: FilterGroup | null }): string =>
  `SELECT count() AS ${quoteIdentifier('count')} FROM ${qualify(q.ref)}${whereOf(q.filters)}`;
