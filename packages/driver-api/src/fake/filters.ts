import { suiteError, type CellValue, type FilterCondition, type FilterGroup } from '@suite/contracts';

import { compareValues, sameValue, textOf } from './values';

// Filters (spec 02 §2.6) for the fake engine: rendered as readable SQL by the dialect, evaluated in JavaScript by
// the engine. Disabled conditions and groups are ignored; an empty group matches everything.

export interface FilterSql {
  quote(name: string): string;
  literal(value: CellValue): string;
}

const LIKE_ESCAPE = /[\\%_]/g;

function likeLiteral(sql: FilterSql, value: CellValue, before: string, after: string): string {
  return `${sql.literal(`${before}${textOf(value).replace(LIKE_ESCAPE, '\\$&')}${after}`)} ESCAPE '\\'`;
}

function asList(value: FilterCondition['value']): CellValue[] {
  return Array.isArray(value) ? value : value === null ? [] : [value];
}

function scalar(value: FilterCondition['value']): CellValue {
  return Array.isArray(value) ? (value[0] ?? null) : value;
}

function renderCondition(sql: FilterSql, c: FilterCondition): string {
  if (c.operator === 'raw') return `(${c.rawSql ?? 'TRUE'})`;
  if (c.column === null) throw suiteError('INVALID_INPUT', `Filter operator ${c.operator} needs a column`);
  const col = sql.quote(c.column);
  const value = scalar(c.value);
  switch (c.operator) {
    case 'eq':
      return value === null ? `${col} IS NULL` : `${col} = ${sql.literal(value)}`;
    case 'neq':
      return value === null ? `${col} IS NOT NULL` : `${col} <> ${sql.literal(value)}`;
    case 'lt':
      return `${col} < ${sql.literal(value)}`;
    case 'lte':
      return `${col} <= ${sql.literal(value)}`;
    case 'gt':
      return `${col} > ${sql.literal(value)}`;
    case 'gte':
      return `${col} >= ${sql.literal(value)}`;
    case 'contains':
      return `${col} ILIKE ${likeLiteral(sql, value, '%', '%')}`;
    case 'notContains':
      return `${col} NOT ILIKE ${likeLiteral(sql, value, '%', '%')}`;
    case 'startsWith':
      return `${col} ILIKE ${likeLiteral(sql, value, '', '%')}`;
    case 'endsWith':
      return `${col} ILIKE ${likeLiteral(sql, value, '%', '')}`;
    case 'isNull':
      return `${col} IS NULL`;
    case 'isNotNull':
      return `${col} IS NOT NULL`;
    case 'isEmpty':
      return `${col} = ''`;
    case 'isNotEmpty':
      return `${col} <> ''`;
    case 'in': {
      const list = asList(c.value);
      return list.length === 0 ? 'FALSE' : `${col} IN (${list.map((v) => sql.literal(v)).join(', ')})`;
    }
    case 'notIn': {
      const list = asList(c.value);
      return list.length === 0 ? 'TRUE' : `${col} NOT IN (${list.map((v) => sql.literal(v)).join(', ')})`;
    }
    case 'between': {
      const [low = null, high = null] = asList(c.value);
      return `${col} BETWEEN ${sql.literal(low)} AND ${sql.literal(high)}`;
    }
    case 'isTrue':
      return `${col} = TRUE`;
    case 'isFalse':
      return `${col} = FALSE`;
  }
}

/** The WHERE clause body, or null when nothing is enabled. */
export function renderFilter(sql: FilterSql, group: FilterGroup | null): string | null {
  if (!group?.enabled) return null;
  const parts: string[] = [];
  for (const item of group.items) {
    if (!item.enabled) continue;
    const part = item.type === 'group' ? renderFilter(sql, item) : renderCondition(sql, item);
    if (part !== null) parts.push(item.type === 'group' ? `(${part})` : part);
  }
  if (parts.length === 0) return null;
  return parts.join(group.op === 'and' ? ' AND ' : ' OR ');
}

const RAW = /^\s*"((?:[^"]|"")+)"\s*(=|<>|<=|>=|<|>)\s*(-?\d+(?:\.\d+)?|'(?:[^']|'')*')\s*$/;

/** The fake engine understands one raw form: `"column" <op> <number or 'string'>`. */
function evaluateRaw(rawSql: string, read: (column: string) => CellValue): boolean {
  const match = RAW.exec(rawSql);
  if (!match) {
    throw suiteError('QUERY_ERROR', 'FakeDriver: raw filters must look like "column" > 25', {
      engineCode: '42601',
    });
  }
  const [, quoted = '', op = '=', literal = ''] = match;
  const cell = read(quoted.replaceAll('""', '"'));
  if (cell === null) return false;
  const value: CellValue = literal.startsWith("'")
    ? literal.slice(1, -1).replaceAll("''", "'")
    : Number(literal);
  const order = compareValues(cell, value);
  if (order === null) return false;
  return {
    '=': order === 0,
    '<>': order !== 0,
    '<': order < 0,
    '<=': order <= 0,
    '>': order > 0,
    '>=': order >= 0,
  }[op as '='];
}

function evaluateCondition(c: FilterCondition, read: (column: string) => CellValue): boolean {
  if (c.operator === 'raw') return evaluateRaw(c.rawSql ?? '', read);
  if (c.column === null) throw suiteError('INVALID_INPUT', `Filter operator ${c.operator} needs a column`);
  const cell = read(c.column);
  const value = scalar(c.value);
  const ordered = (test: (order: number) => boolean): boolean => {
    if (cell === null || value === null) return false;
    const order = compareValues(cell, value);
    return order !== null && test(order);
  };
  const like = (test: (text: string, needle: string) => boolean): boolean =>
    cell !== null && test(textOf(cell).toLowerCase(), textOf(value).toLowerCase());
  switch (c.operator) {
    case 'eq':
      return value === null ? cell === null : cell !== null && sameValue(cell, value);
    case 'neq':
      return value === null ? cell !== null : cell !== null && !sameValue(cell, value);
    case 'lt':
      return ordered((o) => o < 0);
    case 'lte':
      return ordered((o) => o <= 0);
    case 'gt':
      return ordered((o) => o > 0);
    case 'gte':
      return ordered((o) => o >= 0);
    case 'contains':
      return like((text, needle) => text.includes(needle));
    case 'notContains':
      return like((text, needle) => !text.includes(needle));
    case 'startsWith':
      return like((text, needle) => text.startsWith(needle));
    case 'endsWith':
      return like((text, needle) => text.endsWith(needle));
    case 'isNull':
      return cell === null;
    case 'isNotNull':
      return cell !== null;
    case 'isEmpty':
      return cell === '';
    case 'isNotEmpty':
      return cell !== null && cell !== '';
    case 'in':
      return cell !== null && asList(c.value).some((v) => v !== null && sameValue(cell, v));
    case 'notIn':
      return cell !== null && !asList(c.value).some((v) => v !== null && sameValue(cell, v));
    case 'between': {
      const [low = null, high = null] = asList(c.value);
      if (cell === null || low === null || high === null) return false;
      const fromLow = compareValues(cell, low);
      const toHigh = compareValues(cell, high);
      return fromLow !== null && toHigh !== null && fromLow >= 0 && toHigh <= 0;
    }
    case 'isTrue':
      return cell === true;
    case 'isFalse':
      return cell === false;
  }
}

/** A condition counts when enabled; a group counts when enabled and something inside it counts. */
function counts(item: FilterCondition | FilterGroup): boolean {
  return item.enabled && (item.type === 'condition' || item.items.some(counts));
}

/** Whether a row passes the filter. Matches `renderFilter`: what renders to nothing is ignored. */
export function evaluateFilter(group: FilterGroup | null, read: (column: string) => CellValue): boolean {
  if (!group?.enabled) return true;
  const items = group.items.filter(counts);
  if (items.length === 0) return true;
  const test = (item: (typeof items)[number]): boolean =>
    item.type === 'group' ? evaluateFilter(item, read) : evaluateCondition(item, read);
  return group.op === 'and' ? items.every(test) : items.some(test);
}
