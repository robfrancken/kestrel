import type { CellKind, CellValue } from '@freetable/contracts';

// Value helpers for the fake engine. Values are stored exactly as written, so every CellValue round-trips.

/** The CellKind for a declared type, Postgres-style: 'varchar(100)' → text, 'numeric(40,0)' → decimal. */
export function kindOf(dataType: string): CellKind {
  const base = baseTypeOf(dataType);
  if (base.endsWith('[]')) return 'array';
  if (['smallint', 'integer', 'int', 'int2', 'int4', 'real', 'double precision', 'float'].includes(base))
    return 'number';
  if (['bigint', 'int8'].includes(base)) return 'bigint';
  if (['numeric', 'decimal'].includes(base)) return 'decimal';
  if (['boolean', 'bool'].includes(base)) return 'boolean';
  if (['text', 'varchar', 'character varying', 'char', 'character'].includes(base)) return 'text';
  if (['json', 'jsonb'].includes(base)) return 'json';
  if (['bytea', 'blob'].includes(base)) return 'binary';
  if (base === 'date') return 'date';
  if (base === 'time' || base === 'timetz') return 'time';
  if (base === 'timestamp' || base === 'timestamptz') return 'timestamp';
  if (base === 'interval') return 'interval';
  if (base === 'uuid') return 'uuid';
  return 'other';
}

/** 'character varying(255)' → 'character varying'. */
export function baseTypeOf(dataType: string): string {
  return dataType
    .replace(/\(.*\)/, '')
    .trim()
    .toLowerCase();
}

/** Length, or precision and scale, from a declared type: 'varchar(100)', 'numeric(10,2)'. */
export function typeParams(dataType: string): {
  length: number | null;
  precision: number | null;
  scale: number | null;
} {
  const match = /\((\d+)(?:\s*,\s*(\d+))?\)/.exec(dataType);
  if (!match?.[1]) return { length: null, precision: null, scale: null };
  const kind = kindOf(dataType);
  if (kind === 'decimal')
    return { length: null, precision: Number(match[1]), scale: match[2] ? Number(match[2]) : 0 };
  return { length: Number(match[1]), precision: null, scale: null };
}

type Comparable = { type: 'number'; value: number } | { type: 'text'; value: string } | { type: 'other' };

function comparable(value: CellValue): Comparable {
  if (typeof value === 'number') return { type: 'number', value };
  if (typeof value === 'boolean') return { type: 'number', value: value ? 1 : 0 };
  if (typeof value === 'string') return { type: 'text', value };
  if (value === null) return { type: 'other' };
  switch (value.$t) {
    case 'bigint':
    case 'decimal':
      return { type: 'number', value: Number(value.v) };
    case 'date':
    case 'time':
    case 'timestamp':
    case 'interval':
    case 'json':
    case 'other':
      return { type: 'text', value: value.v };
    default:
      return { type: 'other' };
  }
}

/** Compares two non-null values, or returns null when they can't be ordered. */
export function compareValues(a: CellValue, b: CellValue): number | null {
  const left = comparable(a);
  const right = comparable(b);
  if (left.type === 'number' && right.type === 'number') return Math.sign(left.value - right.value);
  if (left.type === 'text' && right.type === 'text')
    return left.value < right.value ? -1 : left.value > right.value ? 1 : 0;
  if (left.type === 'other' || right.type === 'other') return null;
  const l = String(left.value);
  const r = String(right.value);
  return l < r ? -1 : l > r ? 1 : 0;
}

/** SQL equality between non-null values: 1 = 1.0 = '1'::bigint. */
export function sameValue(a: CellValue, b: CellValue): boolean {
  const order = compareValues(a, b);
  return order === null ? JSON.stringify(a) === JSON.stringify(b) : order === 0;
}

/** The value as text, for LIKE-style filters. */
export function textOf(value: CellValue): string {
  if (value === null) return '';
  if (typeof value !== 'object') return String(value);
  return 'v' in value && typeof value.v === 'string' ? value.v : JSON.stringify(value);
}
