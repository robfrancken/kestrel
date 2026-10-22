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

// Browsing queries with filters (spec 02 §2.6 and §7.5, WP 5.4 plan §2.9): Postgres's shapes in DuckDB's SQL. Text
// matches compare the column as VARCHAR with ILIKE, `%`, `_` and `\` escaped in the value.

const COMPARE: Partial<Record<FilterCondition['operator'], string>> = {
  lt: '<',
  lte: '<=',
  gt: '>',
  gte: '>=',
};

/** `%`, `_` and the escape character itself, escaped with `\` for LIKE. */
const escapeLike = (text: string): string => text.replace(/[\\%_]/g, (c) => `\\${c}`);

function textOf(value: CellValue | CellValue[] | null): string {
  if (value === null || Array.isArray(value))
    throw suiteError('INVALID_INPUT', 'This filter needs a single value.');
  if (typeof value !== 'object') return String(value);
  return 'v' in value && typeof value.v === 'string' ? value.v : JSON.stringify(value);
}

function list(value: CellValue | CellValue[] | null): CellValue[] {
  if (!Array.isArray(value)) throw suiteError('INVALID_INPUT', 'This filter needs a list of values.');
  return value;
}

function inList(col: string, values: CellValue[], negate: boolean): string {
  const present = values.filter((v) => v !== null);
  const hasNull = present.length < values.length;
  const items = `(${present.map((v) => literal(v)).join(', ')})`;
  if (!negate) {
    if (present.length === 0) return hasNull ? `${col} IS NULL` : 'FALSE';
    return hasNull ? `(${col} IN ${items} OR ${col} IS NULL)` : `${col} IN ${items}`;
  }
  if (present.length === 0) return hasNull ? `${col} IS NOT NULL` : 'TRUE';
  return hasNull ? `(${col} NOT IN ${items} AND ${col} IS NOT NULL)` : `${col} NOT IN ${items}`;
}

function conditionSql(c: FilterCondition): string | null {
  if (c.operator === 'raw') {
    const raw = c.rawSql?.trim() ?? '';
    return raw === '' ? null : `(${raw})`;
  }
  if (c.column === null) throw suiteError('INVALID_INPUT', `The ${c.operator} filter needs a column.`);
  const col = quoteIdentifier(c.column);
  const like = (pattern: string) =>
    `${col}::VARCHAR ILIKE ${stringLiteral(pattern)} ESCAPE ${stringLiteral('\\')}`;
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
      return `${col}::VARCHAR = ''`;
    case 'isNotEmpty':
      return `${col}::VARCHAR <> ''`;
    case 'in':
    case 'notIn':
      return inList(col, list(c.value), c.operator === 'notIn');
    case 'between': {
      const values = list(c.value);
      if (values.length !== 2) throw suiteError('INVALID_INPUT', 'The between filter needs two values.');
      return `${col} BETWEEN ${literal(values[0] ?? null)} AND ${literal(values[1] ?? null)}`;
    }
    case 'isTrue':
      return `${col} IS TRUE`;
    case 'isFalse':
      return `${col} IS FALSE`;
    default:
      throw suiteError('INVALID_INPUT', `Unknown filter operator ${String(c.operator)}.`);
  }
}

/** A group's SQL, or null when it has nothing enabled. Nested groups are parenthesized. */
function groupSql(g: FilterGroup): string | null {
  if (!g.enabled) return null;
  const parts: string[] = [];
  for (const item of g.items) {
    if (!item.enabled) continue;
    const sql = item.type === 'group' ? groupSql(item) : conditionSql(item);
    if (sql === null) continue;
    const nested = item.type === 'group' && item.items.filter((i) => i.enabled).length > 1;
    parts.push(nested ? `(${sql})` : sql);
  }
  return parts.length === 0 ? null : parts.join(g.op === 'or' ? ' OR ' : ' AND ');
}

const whereClause = (filters: FilterGroup | null): string => {
  const sql = filters === null ? null : groupSql(filters);
  return sql === null ? '' : ` WHERE ${sql}`;
};

const whole = (n: number, what: string): number => {
  if (!Number.isSafeInteger(n) || n < 0)
    throw suiteError('INVALID_INPUT', `${what} must be a whole number ≥ 0.`);
  return n;
};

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
  const order =
    q.sort.length === 0
      ? ''
      : ` ORDER BY ${q.sort.map((s) => `${quoteIdentifier(s.column)} ${s.direction === 'desc' ? 'DESC' : 'ASC'}`).join(', ')}`;
  return (
    `SELECT ${columns} FROM ${qualify(q.ref)}${whereClause(q.filters)}${order}` +
    ` LIMIT ${whole(q.limit, 'The limit')} OFFSET ${whole(q.offset, 'The offset')}`
  );
}

export const countSql = (q: { ref: ObjectRef; filters: FilterGroup | null }): string =>
  `SELECT count(*) AS "count" FROM ${qualify(q.ref)}${whereClause(q.filters)}`;
