import { suiteError, type CellKind, type CellValue, type ColumnMeta } from '@suite/contracts';

import type { TdsColumn } from './tds-port';

// tedious's values as CellValues (WP 5.3 plan §2.6), driven by the column's metadata. With the pinned patch, decimal,
// numeric, money and smallmoney arrive as exact strings and a datetimeoffset keeps its offset; dates arrive as UTC
// instants (`useUTC`) with their 100 ns remainder in `nanosecondsDelta`, so the text is the stored value, never shifted.

/** A date as tedious gives it: the UTC instant, the part below a millisecond, and a datetimeoffset's offset. */
type TdsDate = Date & { nanosecondsDelta?: number; offsetMinutes?: number };

/** The column's SQL Server type name: tedious's name, its fixed-length variant, or its length. */
function typeNameOf(column: TdsColumn): string {
  const { type, dataLength = 0, precision, scale } = column;
  const length = (perChar: number) => (dataLength === 0xffff ? 'max' : String(dataLength / perChar));
  switch (type.name) {
    case 'IntN':
      return (
        ({ 1: 'tinyint', 2: 'smallint', 4: 'int', 8: 'bigint' } as Record<number, string>)[dataLength] ??
        'int'
      );
    case 'BitN':
      return 'bit';
    case 'FloatN':
      return dataLength === 4 ? 'real' : 'float';
    case 'MoneyN':
      return dataLength === 4 ? 'smallmoney' : 'money';
    case 'DateTimeN':
      return dataLength === 4 ? 'smalldatetime' : 'datetime';
    case 'Decimal':
    case 'DecimalN':
      return `decimal(${precision ?? 18},${scale ?? 0})`;
    case 'Numeric':
    case 'NumericN':
      return `numeric(${precision ?? 18},${scale ?? 0})`;
    case 'Time':
    case 'DateTime2':
    case 'DateTimeOffset':
      return `${type.name.toLowerCase()}(${scale ?? 7})`;
    case 'Char':
    case 'VarChar':
    case 'Binary':
    case 'VarBinary':
      // A rowversion is binary(8) with its own user type.
      return column.userType === 80 ? 'rowversion' : `${type.name.toLowerCase()}(${length(1)})`;
    case 'NChar':
    case 'NVarChar':
      return `${type.name.toLowerCase()}(${length(2)})`;
    case 'Variant':
      return 'sql_variant';
    case 'UDT':
      return (column.udtInfo?.typeName ?? 'udt').toLowerCase();
    default:
      return type.name.toLowerCase();
  }
}

const KINDS: Record<string, CellKind> = {
  TinyInt: 'number',
  SmallInt: 'number',
  Int: 'number',
  IntN: 'number',
  Real: 'number',
  Float: 'number',
  FloatN: 'number',
  BigInt: 'bigint',
  Bit: 'boolean',
  BitN: 'boolean',
  Decimal: 'decimal',
  DecimalN: 'decimal',
  Numeric: 'decimal',
  NumericN: 'decimal',
  Money: 'decimal',
  SmallMoney: 'decimal',
  MoneyN: 'decimal',
  Date: 'date',
  Time: 'time',
  DateTime: 'timestamp',
  SmallDateTime: 'timestamp',
  DateTimeN: 'timestamp',
  DateTime2: 'timestamp',
  DateTimeOffset: 'timestamp',
  UniqueIdentifier: 'uuid',
  Char: 'text',
  VarChar: 'text',
  NChar: 'text',
  NVarChar: 'text',
  Text: 'text',
  NText: 'text',
  Binary: 'binary',
  VarBinary: 'binary',
  Image: 'binary',
  UDT: 'binary',
  Xml: 'other',
  Variant: 'other',
};

function kindOf(column: TdsColumn): CellKind {
  const kind = KINDS[column.type.name];
  if (kind === undefined)
    throw suiteError('QUERY_ERROR', `The column ${column.colName} has a type this driver can't read yet.`, {
      hint: "This column's type isn't supported yet: CAST it to nvarchar(max) to read it.",
    });
  return column.type.name === 'IntN' && column.dataLength === 8 ? 'bigint' : kind;
}

export function columnMetaOf(column: TdsColumn): ColumnMeta {
  return {
    name: column.colName,
    typeName: typeNameOf(column),
    kind: kindOf(column),
    nullable: column.flags === undefined ? null : (column.flags & 0x01) === 1,
    source: null,
  };
}

const pad = (value: number, width = 2) => String(value).padStart(width, '0');

/** A value tedious gives as text or a number (bigint, decimals, xml, a variant's base value), as text. */
const text = (value: unknown): string =>
  typeof value === 'string'
    ? value
    : typeof value === 'number' || typeof value === 'bigint' || typeof value === 'boolean'
      ? String(value)
      : JSON.stringify(value);

/** The 100 ns ticks below a second, as `digits` digits after a point (none for 0). */
function fraction(date: TdsDate, digits: number): string {
  if (digits <= 0) return '';
  const ticks = date.getUTCMilliseconds() * 10_000 + Math.round((date.nanosecondsDelta ?? 0) * 1e7);
  return `.${String(ticks).padStart(7, '0').slice(0, digits)}`;
}

const datePart = (date: Date) =>
  `${pad(date.getUTCFullYear(), 4)}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
const timePart = (date: TdsDate, digits: number) =>
  `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}${fraction(date, digits)}`;

/** A datetimeoffset as SQL Server prints it: the wall time at the stored offset, then the offset. */
function withOffset(date: TdsDate, digits: number): string {
  const minutes = date.offsetMinutes;
  if (minutes === undefined)
    throw suiteError('INTERNAL', "tedious's value patch isn't applied: a datetimeoffset lost its offset.");
  const wall: TdsDate = new Date(date.getTime() + minutes * 60_000);
  wall.nanosecondsDelta = date.nanosecondsDelta;
  const sign = minutes < 0 ? '-' : '+';
  const abs = Math.abs(minutes);
  return `${datePart(wall)} ${timePart(wall, digits)} ${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

/** A sql_variant's value as text: its base type isn't in the column's metadata. */
function variantText(value: unknown): string {
  if (Buffer.isBuffer(value)) return `0x${value.toString('hex').toUpperCase()}`;
  if (value instanceof Date) {
    const date = value as TdsDate;
    const text = `${datePart(date)} ${timePart(date, 7)}`.replace(/\.?0+$/, '');
    return date.offsetMinutes === undefined ? text : withOffset(date, 7);
  }
  return text(value);
}

export function cellOf(value: unknown, column: TdsColumn): CellValue {
  if (value === null || value === undefined) return null;
  const scale = column.scale ?? 7;
  switch (kindOf(column)) {
    case 'number':
      return value as number;
    case 'bigint': {
      const digits = text(value);
      const number = Number(digits);
      return Number.isSafeInteger(number) ? number : { $t: 'bigint', v: digits };
    }
    case 'boolean':
      return value as boolean;
    case 'decimal':
      return { $t: 'decimal', v: text(value) };
    case 'date':
      return { $t: 'date', v: datePart(value as Date) };
    case 'time':
      return { $t: 'time', v: timePart(value as TdsDate, scale) };
    case 'timestamp': {
      const date = value as TdsDate;
      const name = typeNameOf(column);
      if (column.type.name === 'DateTimeOffset')
        return { $t: 'timestamp', v: withOffset(date, scale), tz: true };
      const digits = name === 'datetime' ? 3 : name === 'smalldatetime' ? 0 : scale;
      return { $t: 'timestamp', v: `${datePart(date)} ${timePart(date, digits)}`, tz: false };
    }
    case 'binary':
      return { $t: 'bytes', base64: (value as Buffer).toString('base64') };
    case 'other':
      return {
        $t: 'other',
        v: column.type.name === 'Variant' ? variantText(value) : text(value),
        typeName: typeNameOf(column),
      };
    default:
      return text(value);
  }
}
