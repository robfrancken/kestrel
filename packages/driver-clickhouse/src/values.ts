import type { CellKind, CellValue, ColumnMeta } from '@suite/contracts';

import { baseOf, isNullable, parseType, type ChType } from './type-name';

// ClickHouse values → CellValue (WP 5.5 plan §2.7, Q7). The driver asks for 64-bit and wider integers and decimals as
// exact strings, and for timestamps as UTC instants (`date_time_output_format = iso`), which it shows in the column's
// own time zone, else the session's, else the server's. A value in a shape the driver didn't ask for fails the
// statement instead of becoming a wrong value: a query's own SETTINGS can turn the quoting off.

/** A value whose JSON shape doesn't fit its type; `settings` when the query's SETTINGS changed how values are sent. */
export class ValueShapeError extends Error {
  constructor(readonly settings: boolean) {
    super('A value came in a shape its type doesn’t have');
  }
}

const SAFE = Number.MAX_SAFE_INTEGER;
const INTEGER = /^-?\d+$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const INSTANT = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})(\.\d+)?Z$/;
const DENORMALS = new Set(['inf', '-inf', '+inf', 'nan', '-nan', '+nan']);

const KINDS: Partial<Record<ChType['kind'], CellKind>> = {
  float: 'number',
  decimal: 'decimal',
  bool: 'boolean',
  string: 'text',
  uuid: 'uuid',
  date: 'date',
  datetime: 'timestamp',
  time: 'time',
  enum: 'enum',
  ip: 'text',
  array: 'array',
  json: 'json',
};

export function kindOf(type: ChType): CellKind {
  const base = baseOf(type);
  if (base.kind === 'int') return base.bits >= 64 ? 'bigint' : 'number';
  return KINDS[base.kind] ?? 'other';
}

/** Query results have no source table over HTTP, so they are never editable (`rowEdits: false` says so too). */
export function columnMetaOf(meta: { name: string; type: string }, type = parseType(meta.type)): ColumnMeta {
  return {
    name: meta.name,
    typeName: meta.type,
    kind: kindOf(type),
    nullable: isNullable(type),
    source: null,
  };
}

// One formatter per zone; a zone Intl doesn't know is shown in UTC, which is still the right instant.
const FORMATS = new Map<string, Intl.DateTimeFormat>();
function formatOf(zone: string): Intl.DateTimeFormat {
  let format = FORMATS.get(zone);
  if (format === undefined) {
    try {
      format = new Intl.DateTimeFormat('en-CA', {
        timeZone: zone,
        hourCycle: 'h23',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        timeZoneName: 'longOffset',
      });
    } catch {
      format = formatOf('UTC');
    }
    FORMATS.set(zone, format);
  }
  return format;
}

/** `2026-10-28T12:34:56.123456789Z` in `zone`: `2026-10-28 18:04:56.123456789 +05:30`, the fraction copied as sent. */
export function zonedTimestamp(iso: string, zone: string): string {
  const match = INSTANT.exec(iso);
  if (!match) throw new ValueShapeError(true);
  const instant = new Date(`${match[1]}T${match[2]}Z`);
  if (Number.isNaN(instant.getTime())) throw new ValueShapeError(false);
  const parts = Object.fromEntries(
    formatOf(zone)
      .formatToParts(instant)
      .map((part) => [part.type, part.value]),
  );
  const offset = (parts.timeZoneName ?? 'GMT').replace(/^GMT/, '') || '+00:00';
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}${match[3] ?? ''} ${offset}`;
}

const json = (value: unknown): CellValue => ({ $t: 'json', v: JSON.stringify(value) });
const other = (value: unknown, typeName: string): CellValue => ({
  $t: 'other',
  v: typeof value === 'string' ? value : JSON.stringify(value),
  typeName,
});

function integer(value: unknown, bits: number): CellValue {
  if (bits < 64) {
    if (typeof value === 'number' && Number.isInteger(value)) return value;
    throw new ValueShapeError(false);
  }
  if (typeof value === 'number') throw new ValueShapeError(true);
  if (typeof value !== 'string' || !INTEGER.test(value)) throw new ValueShapeError(false);
  const number = Number(value);
  return Math.abs(number) <= SAFE ? number : { $t: 'bigint', v: value };
}

function float(value: unknown, name: string): CellValue {
  if (typeof value === 'number') return value;
  if (typeof value === 'string' && DENORMALS.has(value)) return { $t: 'other', v: value, typeName: name };
  throw new ValueShapeError(typeof value === 'string');
}

const text = (value: unknown): string => {
  if (typeof value !== 'string') throw new ValueShapeError(false);
  return value;
};

export function cellOf(value: unknown, type: ChType, zone: string): CellValue {
  if (value === null) {
    if (type.kind === 'nullable' || type.kind === 'lowCardinality' || type.kind === 'nothing') return null;
    if (type.kind === 'variant' || type.kind === 'json' || type.kind === 'unknown') return null;
    throw new ValueShapeError(false);
  }
  switch (type.kind) {
    case 'nullable':
    case 'lowCardinality':
      return cellOf(value, type.of, zone);
    case 'int':
      return integer(value, type.bits);
    case 'float':
      return float(value, type.name);
    case 'decimal':
      if (typeof value === 'number') throw new ValueShapeError(true);
      return { $t: 'decimal', v: text(value) };
    case 'bool':
      if (typeof value !== 'boolean') throw new ValueShapeError(false);
      return value;
    case 'string':
    case 'uuid':
    case 'enum':
    case 'ip':
      return text(value);
    case 'date':
      if (!DATE.test(text(value))) throw new ValueShapeError(false);
      return { $t: 'date', v: text(value) };
    case 'datetime':
      return { $t: 'timestamp', v: zonedTimestamp(text(value), type.zone ?? zone), tz: true };
    case 'time':
      return { $t: 'time', v: text(value) };
    case 'array':
      if (!Array.isArray(value)) throw new ValueShapeError(false);
      return { $t: 'array', v: value.map((element: unknown) => cellOf(element, type.of, zone)) };
    case 'json':
      return json(value);
    case 'variant':
      return typeof value === 'object' ? json(value) : (value as string | number | boolean);
    case 'nothing':
      return null;
    case 'other':
    case 'unknown':
      return other(value, type.name);
  }
}
