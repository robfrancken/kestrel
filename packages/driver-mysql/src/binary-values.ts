import type { TypeCast } from 'mysql2';

import type { FieldInfo } from './values';

// Rows of a prepared statement (WP 5.13, PARAM-2). They come in the binary protocol, while the text path maps the raw
// text-protocol bytes (type-cast.ts, values.ts). Every length-coded value (strings, BLOBs, DECIMAL, JSON, GEOMETRY,
// BIT, ENUM…) is the same bytes in both protocols, so binaryTypeCast reads it raw. Numbers, dates and times are packed;
// mysql2 decodes them with the connection's dateStrings and bigNumberStrings, and binaryCellAsText writes each back
// as the text the server would have sent. values.ts' toCellValue then maps both paths alike (DATA-10).

/** A column definition as binaryCellAsText reads it: `decimals` is the scale, or fractional-second digits. */
export interface BinaryField extends FieldInfo {
  decimals: number;
}

const T = { FLOAT: 4, DOUBLE: 5, TIMESTAMP: 7, TIME: 11, DATETIME: 12, YEAR: 13 } as const;
const FRACTIONAL_SECONDS = new Set<number>([T.TIMESTAMP, T.TIME, T.DATETIME]);

/** The types the binary protocol packs into fixed-width numbers or date structs instead of length-coded text. */
const PACKED = new Set([
  'TINY',
  'SHORT',
  'LONG',
  'INT24',
  'LONGLONG',
  'YEAR',
  'FLOAT',
  'DOUBLE',
  'NULL',
  'DATE',
  'NEWDATE',
  'DATETIME',
  'TIMESTAMP',
  'TIME',
]);

export const binaryTypeCast: Exclude<TypeCast, boolean> = (field, next) =>
  PACKED.has(field.type) ? next() : field.buffer();

/** A fixed scale (FLOAT(M,D), DOUBLE(M,D)); MySQL sends 31 (MariaDB 39) for none. */
const fixedScale = (decimals: number): boolean => decimals > 0 && decimals < 31;

/**
 * A FLOAT or DOUBLE as the text protocol writes it: a fixed scale as that many decimals; otherwise a DOUBLE in full
 * and a FLOAT to FLT_DIG (6) significant digits, which is all MySQL prints of one (dtoa.h, my_gcvt).
 */
function realText(value: number, field: BinaryField): string {
  if (fixedScale(field.decimals)) return value.toFixed(field.decimals);
  return String(field.columnType === T.FLOAT ? Number(value.toPrecision(6)) : value);
}

function numberText(value: number, field: BinaryField): string {
  if (field.columnType === T.FLOAT || field.columnType === T.DOUBLE) return realText(value, field);
  if (field.columnType === T.YEAR) return String(value).padStart(4, '0');
  return String(value);
}

/**
 * mysql2 drops a zero fraction ('…05' for '…05.000') and trailing zeros ('.1' for '.100'); the text protocol always
 * writes the column's number of fractional-second digits.
 */
function temporalText(value: string, field: BinaryField): string {
  const digits = field.decimals;
  if (!FRACTIONAL_SECONDS.has(field.columnType) || digits < 1 || digits > 6) return value;
  const [whole, fraction = ''] = value.split('.');
  return `${whole}.${fraction.padEnd(digits, '0').slice(0, digits)}`;
}

/**
 * What a binary-protocol cell is after binaryTypeCast: raw bytes, or what mysql2 decodes with the connection's
 * options (dateStrings, bigNumberStrings, decimalNumbers off): a number, or the text of a BIGINT, date or time.
 */
export type BinaryCell = Buffer | number | string | null;

/** One binary-protocol value as the bytes the text protocol would have sent. */
export function binaryCellAsText(value: BinaryCell, field: BinaryField): Buffer | null {
  if (value === null || Buffer.isBuffer(value)) return value;
  if (typeof value === 'number') return Buffer.from(numberText(value, field), 'latin1');
  return Buffer.from(temporalText(value, field), 'latin1');
}
