import { suiteError, type CellValue, type TaggedValue } from '@suite/contracts';

import type { SqliteBindValue } from './worker/protocol';

// Bound parameters (WP 5.13, PARAM-2): each CellValue as the value the worker hands to better-sqlite3, which binds it
// with sqlite3_bind_*. Integers bind as INTEGER (a bigint), as `literal()` writes them; fractions as REAL; tagged
// values as their text; bytes as a BLOB. Worked out on the main thread, so the worker only spreads the list.

const INT64_MIN = -(2n ** 63n);
const INT64_MAX = 2n ** 63n - 1n;

const unbindable = (message: string) =>
  suiteError('INVALID_INPUT', message, { data: { reason: 'unbindableValue' } });

/** An integer's text as INTEGER when it fits in 64 bits; otherwise the text, which SQLite reads by affinity. */
function integer(text: string): bigint | string {
  if (!/^[-+]?\d+$/.test(text)) return text;
  const value = BigInt(text);
  return value >= INT64_MIN && value <= INT64_MAX ? value : text;
}

function tagged(value: TaggedValue): SqliteBindValue {
  switch (value.$t) {
    case 'bigint':
      return integer(value.v);
    case 'bytes':
      return Buffer.from(value.base64, 'base64');
    case 'binary':
      if (value.hex.length !== value.size * 2 || !/^(?:[0-9a-fA-F]{2})*$/.test(value.hex))
        throw unbindable('Only the first bytes of this binary value are known, so it cannot be bound.');
      return Buffer.from(value.hex, 'hex');
    case 'array':
      throw unbindable('SQLite has no array values.');
    case 'large':
      throw unbindable('Only a preview of this value is loaded, so it cannot be bound.');
    default:
      return value.v;
  }
}

/** The value better-sqlite3 binds for one CellValue. */
export function bindValue(value: CellValue): SqliteBindValue {
  if (value === null || typeof value === 'string') return value;
  if (typeof value === 'boolean') return value ? 1n : 0n;
  if (typeof value === 'number') {
    if (Number.isNaN(value)) throw unbindable('SQLite cannot store NaN.');
    return Number.isSafeInteger(value) ? BigInt(value) : value;
  }
  return tagged(value);
}

/** The values for a statement's `?` placeholders, in order. */
export function bindValues(values: readonly CellValue[] | undefined): SqliteBindValue[] {
  return values ? values.map(bindValue) : [];
}
