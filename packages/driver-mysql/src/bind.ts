import { suiteError, type CellValue, type TaggedValue } from '@suite/contracts';
import type { ExecuteValues } from 'mysql2';

// Bound parameters (WP 5.13, PARAM-2): each CellValue as the value mysql2 sends in COM_STMT_EXECUTE. Integers bind
// as BigInt, which mysql2 sends as an integer wherever the server reports one (MySQL 8.0.22+ refuses a double for
// LIMIT ?) and as exact digits elsewhere; tagged values bind as their text, and bytes as a BLOB. The server reads
// each as a value of its placeholder, never as SQL.

const unbindable = (message: string) =>
  suiteError('INVALID_INPUT', message, { data: { reason: 'unbindableValue' } });

function tagged(value: TaggedValue): ExecuteValues {
  switch (value.$t) {
    case 'bigint':
      return /^[-+]?\d+$/.test(value.v) ? BigInt(value.v) : value.v;
    case 'bytes':
      return Buffer.from(value.base64, 'base64');
    case 'binary':
      if (value.hex.length !== value.size * 2 || !/^(?:[0-9a-fA-F]{2})*$/.test(value.hex))
        throw unbindable('Only the first bytes of this binary value are known, so it cannot be bound.');
      return Buffer.from(value.hex, 'hex');
    case 'other':
      // GEOMETRY and VECTOR cells are the server's own bytes, in hex (values.ts), as literal() writes them back.
      return value.typeName === 'GEOMETRY' || value.typeName === 'VECTOR'
        ? Buffer.from(value.v, 'hex')
        : value.v;
    case 'array':
      throw unbindable('MySQL has no array values.');
    case 'large':
      throw unbindable('Only a preview of this value is loaded, so it cannot be bound.');
    default:
      return value.v;
  }
}

/** The value mysql2 binds for one CellValue. */
export function bindValue(value: CellValue): ExecuteValues {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw unbindable(`MySQL has no value for ${String(value)}.`);
    return Number.isSafeInteger(value) ? BigInt(value) : value;
  }
  return tagged(value);
}

/** The values for a statement's `?` placeholders, in order; undefined when it has none. */
export function bindValues(values: readonly CellValue[] | undefined): ExecuteValues[] | undefined {
  return values && values.length > 0 ? values.map(bindValue) : undefined;
}
