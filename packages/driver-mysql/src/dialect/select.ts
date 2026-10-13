import {
  suiteError,
  type CellValue,
  type FilterCondition,
  type FilterGroup,
  type ObjectRef,
  type SortSpec,
} from '@suite/contracts';

import { quoteIdentifier as q, qualify } from './quote';

// Browsing SQL (WP 1.2 item 10): SELECT … LIMIT n OFFSET m, COUNT(*), and filters. Contains-style operators lower
// both sides of a LIKE under utf8mb4_bin, so they are case-insensitive whatever the column's collation (binary
// collations compare bytes), and use ESCAPE '!' because the default escape, backslash, depends on sql_mode.

export type Lit = (value: CellValue) => string;

const likePattern = (value: string): string => value.replace(/[!%_]/g, (c) => `!${c}`);

function like(column: string, pattern: string, lit: Lit, negate: boolean): string {
  const text = `LOWER(CAST(${q(column)} AS CHAR CHARACTER SET utf8mb4))`;
  return `${text} ${negate ? 'NOT LIKE' : 'LIKE'} LOWER(${lit(pattern)}) COLLATE utf8mb4_bin ESCAPE '!'`;
}

const asText = (value: FilterCondition['value']): string => {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (value && !Array.isArray(value) && 'v' in value && typeof value.v === 'string') return value.v;
  throw suiteError('INVALID_INPUT', 'This filter needs a text value.');
};

const scalar = (value: FilterCondition['value']): CellValue => {
  if (Array.isArray(value)) throw suiteError('INVALID_INPUT', 'This filter takes one value, not a list.');
  return value;
};

function conditionSql(c: FilterCondition, lit: Lit): string {
  if (c.operator === 'raw') {
    if (!c.rawSql?.trim()) throw suiteError('INVALID_INPUT', 'A raw filter needs SQL.');
    return `(${c.rawSql})`;
  }
  if (c.column === null) throw suiteError('INVALID_INPUT', 'This filter needs a column.');
  const col = q(c.column);
  const list = (): CellValue[] => {
    if (!Array.isArray(c.value)) throw suiteError('INVALID_INPUT', 'This filter needs a list of values.');
    return c.value;
  };
  switch (c.operator) {
    case 'eq':
      return c.value === null ? `${col} IS NULL` : `${col} = ${lit(scalar(c.value))}`;
    case 'neq':
      return c.value === null ? `${col} IS NOT NULL` : `${col} <> ${lit(scalar(c.value))}`;
    case 'lt':
      return `${col} < ${lit(scalar(c.value))}`;
    case 'lte':
      return `${col} <= ${lit(scalar(c.value))}`;
    case 'gt':
      return `${col} > ${lit(scalar(c.value))}`;
    case 'gte':
      return `${col} >= ${lit(scalar(c.value))}`;
    case 'contains':
      return like(c.column, `%${likePattern(asText(c.value))}%`, lit, false);
    case 'notContains':
      return like(c.column, `%${likePattern(asText(c.value))}%`, lit, true);
    case 'startsWith':
      return like(c.column, `${likePattern(asText(c.value))}%`, lit, false);
    case 'endsWith':
      return like(c.column, `%${likePattern(asText(c.value))}`, lit, false);
    case 'isNull':
      return `${col} IS NULL`;
    case 'isNotNull':
      return `${col} IS NOT NULL`;
    case 'isEmpty':
      return `CAST(${col} AS CHAR CHARACTER SET utf8mb4) = ''`;
    case 'isNotEmpty':
      return `CAST(${col} AS CHAR CHARACTER SET utf8mb4) <> ''`;
    case 'in': {
      const values = list();
      return values.length === 0 ? 'FALSE' : `${col} IN (${values.map(lit).join(', ')})`;
    }
    case 'notIn': {
      const values = list();
      return values.length === 0 ? 'TRUE' : `${col} NOT IN (${values.map(lit).join(', ')})`;
    }
    case 'between': {
      const values = list();
      if (values.length !== 2) throw suiteError('INVALID_INPUT', 'BETWEEN needs a low and a high value.');
      return `${col} BETWEEN ${lit(values[0] ?? null)} AND ${lit(values[1] ?? null)}`;
    }
    case 'isTrue':
      return `${col} IS TRUE`;
    case 'isFalse':
      return `${col} IS FALSE`;
  }
}

/** The SQL of each enabled item of a group; empty and disabled groups add nothing. */
function groupParts(group: FilterGroup, lit: Lit): string[] {
  const parts: string[] = [];
  for (const item of group.items) {
    if (!item.enabled) continue;
    if (item.type === 'condition') {
      parts.push(conditionSql(item, lit));
      continue;
    }
    const inner = groupParts(item, lit);
    if (inner.length === 1) parts.push(inner[0] ?? '');
    else if (inner.length > 1) parts.push(`(${inner.join(item.op === 'and' ? ' AND ' : ' OR ')})`);
  }
  return parts;
}

const whereClause = (filters: FilterGroup | null, lit: Lit): string => {
  const parts = filters && filters.enabled ? groupParts(filters, lit) : [];
  return parts.length === 0 ? '' : ` WHERE ${parts.join(filters?.op === 'or' ? ' OR ' : ' AND ')}`;
};

export function selectSql(
  q_: {
    ref: ObjectRef;
    columns: string[] | null;
    filters: FilterGroup | null;
    sort: SortSpec[];
    limit: number;
    offset: number;
  },
  lit: Lit,
): string {
  const columns = q_.columns ? q_.columns.map(q).join(', ') : '*';
  const order = q_.sort.length
    ? ` ORDER BY ${q_.sort.map((s) => `${q(s.column)} ${s.direction === 'desc' ? 'DESC' : 'ASC'}`).join(', ')}`
    : '';
  const limit = Math.max(0, Math.trunc(q_.limit));
  const offset = Math.max(0, Math.trunc(q_.offset));
  return `SELECT ${columns} FROM ${qualify(q_.ref)}${whereClause(q_.filters, lit)}${order} LIMIT ${limit} OFFSET ${offset}`;
}

export const countSql = (c: { ref: ObjectRef; filters: FilterGroup | null }, lit: Lit): string =>
  `SELECT COUNT(*) FROM ${qualify(c.ref)}${whereClause(c.filters, lit)}`;
