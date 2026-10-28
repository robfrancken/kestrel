import { suiteError, type CellValue, type ColumnDef, type EditValue } from '@suite/contracts';

import { checkFragment, stringLiteral, type StandardStrings } from './quote';

// Dialect.literal (spec 02 §7.5, WP 1.1 item 8).

const INTEGER = /^[+-]?\d+$/;
const DECIMAL = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;
const SPECIAL_NUMERIC = /^([+-]?Infinity|NaN)$/i;

/** One element inside an array literal: `"…"` with `\` and `"` escaped, or a bare token. */
function arrayElement(value: CellValue): string {
  if (value === null) return 'NULL';
  if (typeof value === 'boolean') return value ? 't' : 'f';
  if (typeof value === 'number') return String(value);
  const quote = (text: string) => `"${text.replace(/[\\"]/g, (c) => `\\${c}`)}"`;
  if (typeof value === 'string') return quote(value);
  switch (value.$t) {
    case 'array':
      return `{${value.v.map(arrayElement).join(',')}}`;
    case 'binary':
      return quote(`\\x${checkedHex(value.hex, value.size)}`);
    case 'bytes':
      return quote(`\\x${Buffer.from(value.base64, 'base64').toString('hex')}`);
    case 'large':
      throw preview();
    default:
      return quote(value.v);
  }
}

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

/** Bytes from lower-case hex: a bytea literal, or Redshift's `from_hex('…')` for its VARBYTE. */
const bytesLiteral = (hex: string, standardStrings: StandardStrings): string =>
  standardStrings === 'redshift'
    ? `from_hex('${hex}')`
    : `${stringLiteral(`\\x${hex}`, standardStrings)}::bytea`;

export function literal(value: EditValue, standardStrings: StandardStrings, column?: ColumnDef): string {
  if (value === null) return 'NULL';
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : `'${String(value)}'`;
  if (typeof value === 'string') return stringLiteral(value, standardStrings);
  if ('$default' in value) return 'DEFAULT';
  switch (value.$t) {
    case 'bigint':
      return numericText(value.v, true);
    case 'decimal':
      return SPECIAL_NUMERIC.test(value.v) ? `'${value.v}'::numeric` : numericText(value.v, false);
    case 'binary':
      return bytesLiteral(checkedHex(value.hex, value.size), standardStrings);
    case 'bytes':
      return bytesLiteral(Buffer.from(value.base64, 'base64').toString('hex'), standardStrings);
    case 'array': {
      const text = stringLiteral(arrayElement(value), standardStrings);
      return column?.dataType ? `${text}::${checkFragment(column.dataType, 'type')}` : text;
    }
    case 'large':
      throw preview();
    default:
      return stringLiteral(value.v, standardStrings);
  }
}
