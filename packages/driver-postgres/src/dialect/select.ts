import {
  suiteError,
  type CellValue,
  type FilterCondition,
  type FilterGroup,
  type ObjectRef,
  type SortSpec,
} from '@suite/contracts';

import { literal } from './literals';
import { qualify, quoteIdentifier, stringLiteral, type StandardStrings } from './quote';

// Browsing queries with filters (spec 02 §2.6 and §7.5, WP 1.1 item 8).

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

/** A column as text for a filter: Redshift's TEXT is VARCHAR(256), which would cut longer values (WP 5.6). */
const asText = (col: string, standardStrings: StandardStrings): string =>
  standardStrings === 'redshift' ? `CAST(${col} AS VARCHAR(65535))` : `${col}::text`;

function conditionSql(c: FilterCondition, standardStrings: StandardStrings): string | null {
  if (c.operator === 'raw') {
    const raw = c.rawSql?.trim() ?? '';
    return raw === '' ? null : `(${raw})`;
  }
  if (c.column === null) throw suiteError('INVALID_INPUT', `The ${c.operator} filter needs a column.`);
  const col = quoteIdentifier(c.column);
  const lit = (value: CellValue) => literal(value, standardStrings);
  const like = (pattern: string) =>
    `${asText(col, standardStrings)} ILIKE ${stringLiteral(pattern, standardStrings)} ESCAPE ${stringLiteral('\\', standardStrings)}`;
  const single = (): CellValue => {
    if (Array.isArray(c.value)) throw suiteError('INVALID_INPUT', 'This filter needs a single value.');
    return c.value;
  };
  switch (c.operator) {
    case 'eq':
      return single() === null ? `${col} IS NULL` : `${col} = ${lit(single())}`;
    case 'neq':
      return single() === null ? `${col} IS NOT NULL` : `${col} <> ${lit(single())}`;
    case 'lt':
    case 'lte':
    case 'gt':
    case 'gte':
      return `${col} ${COMPARE[c.operator] ?? '='} ${lit(single())}`;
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
      return `${asText(col, standardStrings)} = ''`;
    case 'isNotEmpty':
      return `${asText(col, standardStrings)} <> ''`;
    case 'in':
    case 'notIn': {
      const values = list(c.value);
      const present = values.filter((v) => v !== null);
      const hasNull = present.length < values.length;
      const inList = `(${present.map(lit).join(', ')})`;
      if (c.operator === 'in') {
        if (present.length === 0) return hasNull ? `${col} IS NULL` : 'FALSE';
        return hasNull ? `(${col} IN ${inList} OR ${col} IS NULL)` : `${col} IN ${inList}`;
      }
      if (present.length === 0) return hasNull ? `${col} IS NOT NULL` : 'TRUE';
      return hasNull ? `(${col} NOT IN ${inList} AND ${col} IS NOT NULL)` : `${col} NOT IN ${inList}`;
    }
    case 'between': {
      const values = list(c.value);
      if (values.length !== 2) throw suiteError('INVALID_INPUT', 'The between filter needs two values.');
      return `${col} BETWEEN ${lit(values[0] ?? null)} AND ${lit(values[1] ?? null)}`;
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
function groupSql(g: FilterGroup, standardStrings: StandardStrings): string | null {
  if (!g.enabled) return null;
  const parts: string[] = [];
  for (const item of g.items) {
    if (!item.enabled) continue;
    const sql = item.type === 'group' ? groupSql(item, standardStrings) : conditionSql(item, standardStrings);
    if (sql === null) continue;
    const nested = item.type === 'group' && item.items.filter((i) => i.enabled).length > 1;
    parts.push(nested ? `(${sql})` : sql);
  }
  return parts.length === 0 ? null : parts.join(g.op === 'or' ? ' OR ' : ' AND ');
}

export function whereClause(filters: FilterGroup | null, standardStrings: StandardStrings): string {
  const sql = filters === null ? null : groupSql(filters, standardStrings);
  return sql === null ? '' : ` WHERE ${sql}`;
}

const count = (n: number, what: string): number => {
  if (!Number.isSafeInteger(n) || n < 0)
    throw suiteError('INVALID_INPUT', `${what} must be a whole number ≥ 0.`);
  return n;
};

export function selectSql(
  q: {
    ref: ObjectRef;
    columns: string[] | null;
    filters: FilterGroup | null;
    sort: SortSpec[];
    limit: number;
    offset: number;
  },
  standardStrings: StandardStrings,
): string {
  const columns =
    q.columns === null || q.columns.length === 0 ? '*' : q.columns.map(quoteIdentifier).join(', ');
  const order =
    q.sort.length === 0
      ? ''
      : ` ORDER BY ${q.sort.map((s) => `${quoteIdentifier(s.column)} ${s.direction === 'desc' ? 'DESC' : 'ASC'}`).join(', ')}`;
  return (
    `SELECT ${columns} FROM ${qualify(q.ref)}${whereClause(q.filters, standardStrings)}${order}` +
    ` LIMIT ${count(q.limit, 'The limit')} OFFSET ${count(q.offset, 'The offset')}`
  );
}

export function countSql(
  q: { ref: ObjectRef; filters: FilterGroup | null },
  standardStrings: StandardStrings,
): string {
  return `SELECT count(*) AS "count" FROM ${qualify(q.ref)}${whereClause(q.filters, standardStrings)}`;
}
