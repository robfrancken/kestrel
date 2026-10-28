import { suiteError, type CellValue, type EditValue } from '@suite/contracts';

import { dateText, timestampText } from '../text-forms';
import { stringLiteral } from './quote';

// Dialect.literal for T-SQL (WP 5.3 plan §2.9). Dates and timestamps are written in the forms every DATEFORMAT and
// LANGUAGE reads alike (Review Focus 4), so a session's `SET DATEFORMAT dmy` can't change what a grid edit stores.

const INTEGER = /^[+-]?\d+$/;
const DECIMAL = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;

const preview = () =>
  suiteError('INVALID_INPUT', 'This value is only a preview of a larger one and cannot be written back.');

function numericText(text: string, integer: boolean): string {
  if ((integer ? INTEGER : DECIMAL).test(text)) return text;
  throw suiteError('INVALID_INPUT', `"${text}" is not ${integer ? 'an integer' : 'a number'}.`);
}

const hexLiteral = (hex: string): string => `0x${hex.toLowerCase()}`;
const plain = (text: string): string => `'${text.replaceAll("'", "''")}'`;

export function literal(value: EditValue): string {
  if (value === null) return 'NULL';
  if (typeof value === 'boolean') return value ? '1' : '0';
  if (typeof value === 'number') {
    if (!Number.isFinite(value))
      throw suiteError('INVALID_INPUT', `SQL Server has no value for ${String(value)}.`);
    return String(value);
  }
  if (typeof value === 'string') return stringLiteral(value);
  if ('$default' in value) return 'DEFAULT';
  return taggedLiteral(value);
}

function taggedLiteral(value: Exclude<CellValue, null | boolean | number | string>): string {
  switch (value.$t) {
    case 'bigint':
      return numericText(value.v, true);
    case 'decimal':
      return numericText(value.v, false);
    case 'date':
      return plain(dateText(value.v));
    case 'time':
      return plain(value.v);
    case 'timestamp':
      return plain(timestampText(value.v));
    case 'json':
    case 'other':
      return stringLiteral(value.v);
    case 'binary':
      if (!/^(?:[0-9a-fA-F]{2})*$/.test(value.hex))
        throw suiteError('INVALID_INPUT', 'Binary values must be hexadecimal.');
      if (value.hex.length / 2 !== value.size) throw preview();
      return hexLiteral(value.hex);
    case 'bytes':
      return hexLiteral(Buffer.from(value.base64, 'base64').toString('hex'));
    case 'large':
      throw preview();
    case 'interval':
    case 'array':
      throw suiteError('INVALID_INPUT', `SQL Server has no ${value.$t} values.`);
  }
}
