import { suiteError, type CellValue, type ColumnDef, type EditValue } from '@suite/contracts';

import { checkFragment, stringLiteral } from './quote';

// Dialect.literal for DuckDB (WP 5.4 plan §2.9). Typed values are written as DuckDB's typed literals, or cast to the
// column's own type when there is one (a TIMETZ or a DECIMAL column reads them exactly). JSON for a LIST, ARRAY,
// STRUCT, MAP or UNION column goes through DuckDB's JSON cast, which builds the nested value; values read back as JSON
// (values.ts) so write back the same way.

const INTEGER = /^[+-]?\d+$/;
const DECIMAL = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;
/** A time with an offset (`13:45:00+02`, `13:45:00-05:30`): DuckDB's TIME literal would drop it. */
const TIME_WITH_OFFSET = /[+-]\d{2}(?::?\d{2})?$/;
/** Column types DuckDB builds from JSON with a cast: lists (`INTEGER[]`, `INTEGER[3]`), STRUCT, MAP and UNION. */
const NESTED_TYPE = /\]\s*$|^\s*(?:STRUCT|MAP|UNION)\s*\(/i;

const preview = () =>
  suiteError('INVALID_INPUT', 'This value is only a preview of a larger one and cannot be written back.');

function checkedHex(hex: string, size: number): string {
  if (!/^[0-9a-fA-F]*$/.test(hex) || hex.length % 2 !== 0)
    throw suiteError('INVALID_INPUT', 'Binary values must be hexadecimal.');
  if (hex.length / 2 !== size) throw preview();
  return hex.toLowerCase();
}

function numericText(text: string, integer: boolean): string {
  if ((integer ? INTEGER : DECIMAL).test(text)) return text;
  throw suiteError('INVALID_INPUT', `"${text}" is not ${integer ? 'an integer' : 'a number'}.`);
}

/** `'text'` as the column's own type, or as DuckDB's typed literal `keyword 'text'` without a column. */
const typed = (text: string, keyword: string, column?: ColumnDef): string =>
  column?.dataType
    ? `CAST(${stringLiteral(text)} AS ${checkFragment(column.dataType, 'type')})`
    : `${keyword} ${stringLiteral(text)}`;

function json(text: string, column?: ColumnDef): string {
  const value = `${stringLiteral(text)}::JSON`;
  const type = column?.dataType;
  return type && NESTED_TYPE.test(type) ? `CAST(${value} AS ${checkFragment(type, 'type')})` : value;
}

export function literal(value: EditValue, column?: ColumnDef): string {
  if (value === null) return 'NULL';
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : `'${String(value)}'::DOUBLE`;
  if (typeof value === 'string') return stringLiteral(value);
  if ('$default' in value) return 'DEFAULT';
  return taggedLiteral(value, column);
}

function taggedLiteral(
  value: Exclude<CellValue, null | boolean | number | string>,
  column?: ColumnDef,
): string {
  switch (value.$t) {
    case 'bigint':
      return numericText(value.v, true);
    case 'decimal':
      return numericText(value.v, false);
    case 'date':
      return typed(value.v, 'DATE', column);
    case 'time':
      return typed(value.v, TIME_WITH_OFFSET.test(value.v) ? 'TIMETZ' : 'TIME', column);
    case 'timestamp':
      return typed(value.v, value.tz ? 'TIMESTAMPTZ' : 'TIMESTAMP', column);
    case 'interval':
      return typed(value.v, 'INTERVAL', column);
    case 'json':
      return json(value.v, column);
    case 'binary':
      return `from_hex(${stringLiteral(checkedHex(value.hex, value.size))})`;
    case 'bytes':
      return `from_hex(${stringLiteral(Buffer.from(value.base64, 'base64').toString('hex'))})`;
    case 'array': {
      const list = `[${value.v.map((item) => literal(item)).join(', ')}]`;
      return column?.dataType ? `CAST(${list} AS ${checkFragment(column.dataType, 'type')})` : list;
    }
    case 'large':
      throw preview();
    case 'other':
      return stringLiteral(value.v);
  }
}
