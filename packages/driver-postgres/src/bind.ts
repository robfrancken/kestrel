import { suiteError, type CellValue, type TaggedValue } from '@suite/contracts';

// Bound parameters (WP 5.13, PARAM-2): each CellValue as the value pg sends in Bind. pg turns booleans, numbers and
// strings into their text, a JS array into an array literal and a Buffer into binary-format bytes; the server parses
// each with the type it inferred for its placeholder, so a value is never read as SQL.

const unbindable = (message: string) =>
  suiteError('INVALID_INPUT', message, { data: { reason: 'unbindableValue' } });

/** Every byte of a binary value, or an error when only its first bytes are known. */
function fullBinary(value: Extract<TaggedValue, { $t: 'binary' }>): Buffer {
  if (value.hex.length !== value.size * 2 || !/^(?:[0-9a-fA-F]{2})*$/.test(value.hex))
    throw unbindable('Only the first bytes of this binary value are known, so it cannot be bound.');
  return Buffer.from(value.hex, 'hex');
}

/** The value pg binds for one CellValue. */
export function bindValue(value: CellValue): unknown {
  if (value === null || typeof value !== 'object') return value;
  switch (value.$t) {
    case 'array':
      return value.v.map(bindValue);
    case 'bytes':
      return Buffer.from(value.base64, 'base64');
    case 'binary':
      return fullBinary(value);
    case 'large':
      throw unbindable('Only a preview of this value is loaded, so it cannot be bound.');
    default:
      return value.v;
  }
}

/** The values for a statement's `$1`, `$2`, …; undefined when it has none. */
export function bindValues(values: readonly CellValue[] | undefined): unknown[] | undefined {
  return values && values.length > 0 ? values.map(bindValue) : undefined;
}
