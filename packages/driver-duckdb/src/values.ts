import type { CellKind, CellValue, ColumnMeta } from '@suite/contracts';
import {
  DuckDBDateValue,
  DuckDBDecimalValue,
  DuckDBTypeId,
  timestampValue,
  type DuckDBListType,
  type DuckDBTimestampTZValue,
  type DuckDBType,
  type DuckDBValue,
} from '@duckdb/node-api';

import { lazily } from './lazy';

// DuckDB values as CellValues (WP 5.4 plan §2.6, DUCK-3): exact numbers, times as DuckDB writes them, TIMESTAMPTZ in
// UTC, and LIST, ARRAY, STRUCT, MAP and UNION as JSON text.

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

/** DuckDB's type ids by the CellValue they read as (built on first use: lazy.ts). */
const ids = lazily(() => ({
  big: new Set([
    DuckDBTypeId.BIGINT,
    DuckDBTypeId.UBIGINT,
    DuckDBTypeId.HUGEINT,
    DuckDBTypeId.UHUGEINT,
    DuckDBTypeId.BIGNUM,
  ]),
  numbers: new Set([
    DuckDBTypeId.TINYINT,
    DuckDBTypeId.SMALLINT,
    DuckDBTypeId.INTEGER,
    DuckDBTypeId.UTINYINT,
    DuckDBTypeId.USMALLINT,
    DuckDBTypeId.UINTEGER,
    DuckDBTypeId.FLOAT,
    DuckDBTypeId.DOUBLE,
  ]),
  times: new Set([DuckDBTypeId.TIME, DuckDBTypeId.TIME_NS, DuckDBTypeId.TIME_TZ]),
  timestamps: new Set([
    DuckDBTypeId.TIMESTAMP,
    DuckDBTypeId.TIMESTAMP_S,
    DuckDBTypeId.TIMESTAMP_MS,
    DuckDBTypeId.TIMESTAMP_NS,
  ]),
  nested: new Set([
    DuckDBTypeId.LIST,
    DuckDBTypeId.ARRAY,
    DuckDBTypeId.STRUCT,
    DuckDBTypeId.MAP,
    DuckDBTypeId.UNION,
    DuckDBTypeId.VARIANT,
  ]),
}));

const isJson = (type: DuckDBType): boolean => type.typeId === DuckDBTypeId.VARCHAR && type.alias === 'JSON';

/**
 * A TIMESTAMPTZ as UTC text (`2024-01-01 08:00:00.123456+00`), from its microseconds. The binding's own toString
 * uses a process-wide offset, the machine's zone at start-up; this never does.
 */
function utc(value: DuckDBTimestampTZValue): string {
  if (!value.isFinite) return value.micros > 0n ? 'infinity' : '-infinity';
  return `${timestampValue(value.micros).toString()}+00`;
}

const base64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64');

/** A non-finite float as text; finite ones stay numbers. */
const floatCell = (value: number, type: DuckDBType): CellValue =>
  Number.isFinite(value)
    ? value
    : {
        $t: 'other',
        v: Number.isNaN(value) ? 'NaN' : value > 0 ? 'Infinity' : '-Infinity',
        typeName: type.toString(),
      };

/** A DATE's text. The binding writes DuckDB's infinite dates as day numbers; DuckDB writes them `infinity`. */
const dateText = (value: DuckDBDateValue): string =>
  value.days === DuckDBDateValue.PosInf.days
    ? 'infinity'
    : value.days === DuckDBDateValue.NegInf.days
      ? '-infinity'
      : String(value);

/** A scalar's text, the way DuckDB writes it; TIMESTAMPTZ in UTC. */
const textOf = (value: DuckDBValue, type: DuckDBType): string =>
  type.typeId === DuckDBTypeId.TIMESTAMP_TZ
    ? utc(value as DuckDBTimestampTZValue)
    : type.typeId === DuckDBTypeId.DATE
      ? dateText(value as DuckDBDateValue)
      : String(value);

/** A nested value as JSON text: integers and decimals exact, NaN and the infinities as strings. */
export function jsonTextOf(value: DuckDBValue, type: DuckDBType): string {
  if (value === null) return 'null';
  if (typeof value === 'boolean' || typeof value === 'bigint') return String(value);
  if (typeof value === 'number')
    return Number.isFinite(value) ? String(value) : JSON.stringify(String(value));
  if (value instanceof DuckDBDecimalValue) return value.toString();
  switch (type.typeId) {
    case DuckDBTypeId.LIST:
    case DuckDBTypeId.ARRAY: {
      const items = (value as { items: readonly DuckDBValue[] }).items;
      const item = (type as DuckDBListType).valueType;
      return `[${items.map((v) => jsonTextOf(v, item)).join(',')}]`;
    }
    case DuckDBTypeId.STRUCT: {
      const { entryNames, entryTypes } = type;
      const entries = (value as { entries: Readonly<Record<string, DuckDBValue>> }).entries;
      return `{${entryNames.map((name, i) => `${JSON.stringify(name)}:${jsonTextOf(entries[name] ?? null, entryTypes[i] as DuckDBType)}`).join(',')}}`;
    }
    case DuckDBTypeId.MAP: {
      const { keyType, valueType } = type;
      const entries = (value as { entries: { key: DuckDBValue; value: DuckDBValue }[] }).entries;
      if (keyType.typeId === DuckDBTypeId.VARCHAR)
        return `{${entries.map((e) => `${JSON.stringify(String(e.key))}:${jsonTextOf(e.value, valueType)}`).join(',')}}`;
      return `[${entries.map((e) => `[${jsonTextOf(e.key, keyType)},${jsonTextOf(e.value, valueType)}]`).join(',')}]`;
    }
    case DuckDBTypeId.UNION: {
      const union = value as { tag: string; value: DuckDBValue };
      const { memberTags, memberTypes } = type;
      const member = memberTypes[memberTags.indexOf(union.tag)] as DuckDBType;
      return `{${JSON.stringify(union.tag)}:${jsonTextOf(union.value, member)}}`;
    }
    default:
      return JSON.stringify(textOf(value, type));
  }
}

export function cellOf(value: DuckDBValue, type: DuckDBType): CellValue {
  if (value === null) return null;
  const id = type.typeId;
  if (typeof value === 'boolean') return value;
  if (ids().big.has(id) && typeof value === 'bigint')
    return value >= -MAX_SAFE && value <= MAX_SAFE ? Number(value) : { $t: 'bigint', v: value.toString() };
  if (ids().numbers.has(id) && typeof value === 'number') return floatCell(value, type);
  if (id === DuckDBTypeId.DECIMAL) return { $t: 'decimal', v: String(value) };
  if (id === DuckDBTypeId.VARCHAR) return isJson(type) ? { $t: 'json', v: String(value) } : String(value);
  if (id === DuckDBTypeId.BLOB || id === DuckDBTypeId.GEOMETRY)
    return { $t: 'bytes', base64: base64((value as { bytes: Uint8Array }).bytes) };
  if (id === DuckDBTypeId.DATE) return { $t: 'date', v: dateText(value as DuckDBDateValue) };
  if (ids().times.has(id)) return { $t: 'time', v: String(value) };
  if (ids().timestamps.has(id)) return { $t: 'timestamp', v: String(value), tz: false };
  if (id === DuckDBTypeId.TIMESTAMP_TZ)
    return { $t: 'timestamp', v: utc(value as DuckDBTimestampTZValue), tz: true };
  if (id === DuckDBTypeId.INTERVAL) return { $t: 'interval', v: String(value) };
  if (id === DuckDBTypeId.UUID || id === DuckDBTypeId.ENUM) return String(value);
  if (ids().nested.has(id)) return { $t: 'json', v: jsonTextOf(value, type) };
  return { $t: 'other', v: String(value), typeName: type.toString() };
}

function kindOf(type: DuckDBType): CellKind {
  const id = type.typeId;
  if (id === DuckDBTypeId.BOOLEAN) return 'boolean';
  if (ids().big.has(id)) return 'bigint';
  if (ids().numbers.has(id)) return 'number';
  if (id === DuckDBTypeId.DECIMAL) return 'decimal';
  if (id === DuckDBTypeId.VARCHAR) return isJson(type) ? 'json' : 'text';
  if (id === DuckDBTypeId.BLOB || id === DuckDBTypeId.GEOMETRY) return 'binary';
  if (id === DuckDBTypeId.DATE) return 'date';
  if (ids().times.has(id)) return 'time';
  if (ids().timestamps.has(id) || id === DuckDBTypeId.TIMESTAMP_TZ) return 'timestamp';
  if (id === DuckDBTypeId.INTERVAL) return 'interval';
  if (id === DuckDBTypeId.UUID) return 'uuid';
  if (id === DuckDBTypeId.ENUM) return 'enum';
  if (ids().nested.has(id)) return 'json';
  return 'other';
}

/** A result column. DuckDB reports neither nullability nor the table a column came from. */
export function columnMetaOf(name: string, type: DuckDBType): ColumnMeta {
  return { name, typeName: type.alias ?? type.toString(), kind: kindOf(type), nullable: null, source: null };
}
