import {
  suiteError,
  type CellValue,
  type FilterCondition,
  type FilterGroup,
  type ObjectRef,
  type SortSpec,
} from '@suite/contracts';

import { literal } from './literals';
import { qualify, quoteIdentifier } from './quote';

// SELECT and COUNT with filters (spec 02 §2.6, WP 1.3 item 8). `contains` and friends use LIKE … ESCAPE '\', which
// SQLite folds for ASCII letters only (README); `%`, `_` and `\` in the value are escaped.

const LIKE_SPECIAL = /[\\%_]/g;

/** The text a LIKE pattern is built from: the value as written, or a tagged value's text. */
const textOf = (value: CellValue): string => {
  if (value === null || typeof value !== 'object') return String(value ?? '');
  return 'v' in value && typeof value.v === 'string' ? value.v : '';
};

const like = (value: CellValue, before: string, after: string): string =>
  `${literal(`${before}${textOf(value).replace(LIKE_SPECIAL, '\\$&')}${after}`)} ESCAPE '\\'`;

const list = (value: FilterCondition['value']): CellValue[] =>
  Array.isArray(value) ? value : value === null ? [] : [value];
const scalar = (value: FilterCondition['value']): CellValue =>
  Array.isArray(value) ? (value[0] ?? null) : value;

function condition(c: FilterCondition): string {
  if (c.operator === 'raw') return `(${c.rawSql ?? '1'})`;
  if (c.column === null) throw suiteError('INVALID_INPUT', `The filter ${c.operator} needs a column`);
  const col = quoteIdentifier(c.column);
  const value = scalar(c.value);
  switch (c.operator) {
    case 'eq':
      return value === null ? `${col} IS NULL` : `${col} = ${literal(value)}`;
    case 'neq':
      return value === null ? `${col} IS NOT NULL` : `${col} <> ${literal(value)}`;
    case 'lt':
      return `${col} < ${literal(value)}`;
    case 'lte':
      return `${col} <= ${literal(value)}`;
    case 'gt':
      return `${col} > ${literal(value)}`;
    case 'gte':
      return `${col} >= ${literal(value)}`;
    case 'contains':
      return `${col} LIKE ${like(value, '%', '%')}`;
    case 'notContains':
      return `${col} NOT LIKE ${like(value, '%', '%')}`;
    case 'startsWith':
      return `${col} LIKE ${like(value, '', '%')}`;
    case 'endsWith':
      return `${col} LIKE ${like(value, '%', '')}`;
    case 'isNull':
      return `${col} IS NULL`;
    case 'isNotNull':
      return `${col} IS NOT NULL`;
    case 'isEmpty':
      return `${col} = ''`;
    case 'isNotEmpty':
      return `${col} <> ''`;
    case 'in': {
      const values = list(c.value);
      return values.length === 0 ? '0' : `${col} IN (${values.map((v) => literal(v)).join(', ')})`;
    }
    case 'notIn': {
      const values = list(c.value);
      return values.length === 0 ? '1' : `${col} NOT IN (${values.map((v) => literal(v)).join(', ')})`;
    }
    case 'between': {
      const [low = null, high = null] = list(c.value);
      return `${col} BETWEEN ${literal(low)} AND ${literal(high)}`;
    }
    case 'isTrue':
      return `${col} = 1`;
    case 'isFalse':
      return `${col} = 0`;
  }
}

/** A group as a parenthesised condition, or null when nothing in it is enabled. */
function groupSql(group: FilterGroup): string | null {
  if (!group.enabled) return null;
  const parts = group.items
    .map((item) => (item.type === 'group' ? groupSql(item) : item.enabled ? condition(item) : null))
    .filter((part): part is string => part !== null);
  return parts.length === 0 ? null : `(${parts.join(group.op === 'and' ? ' AND ' : ' OR ')})`;
}

const where = (filters: FilterGroup | null): string => {
  const sql = filters ? groupSql(filters) : null;
  return sql ? ` WHERE ${sql}` : '';
};

export function select(q: {
  ref: ObjectRef;
  columns: string[] | null;
  filters: FilterGroup | null;
  sort: SortSpec[];
  limit: number;
  offset: number;
}): string {
  const columns = q.columns ? q.columns.map(quoteIdentifier).join(', ') : '*';
  const order =
    q.sort.length > 0
      ? ` ORDER BY ${q.sort.map((s) => `${quoteIdentifier(s.column)} ${s.direction === 'asc' ? 'ASC' : 'DESC'}`).join(', ')}`
      : '';
  const limit = Math.max(0, Math.trunc(q.limit));
  const offset = Math.max(0, Math.trunc(q.offset));
  return `SELECT ${columns} FROM ${qualify(q.ref)}${where(q.filters)}${order} LIMIT ${limit} OFFSET ${offset}`;
}

export function count(q: { ref: ObjectRef; filters: FilterGroup | null }): string {
  return `SELECT COUNT(*) FROM ${qualify(q.ref)}${where(q.filters)}`;
}
