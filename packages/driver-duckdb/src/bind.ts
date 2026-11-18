import { suiteError, type CellValue } from '@suite/contracts';
import {
  BIGINT,
  BLOB,
  BOOLEAN,
  DOUBLE,
  HUGEINT,
  VARCHAR,
  blobValue,
  type DuckDBType,
  type DuckDBValue,
} from '@duckdb/node-api';

// Values bound to `$n` placeholders (WP 5.4 plan §2.9, parameterStyle 'dollarNumber'), each with its type. Tagged
// values go as their text, typed VARCHAR, which DuckDB casts where the statement needs another type.

export interface Bound {
  values: DuckDBValue[];
  types: DuckDBType[];
}

function bindOne(value: CellValue): [DuckDBValue, DuckDBType] {
  if (value === null) return [null, VARCHAR];
  if (typeof value === 'boolean') return [value, BOOLEAN];
  if (typeof value === 'number')
    return Number.isSafeInteger(value) ? [BigInt(value), BIGINT] : [value, DOUBLE];
  if (typeof value === 'string') return [value, VARCHAR];
  switch (value.$t) {
    case 'bigint':
      return [BigInt(value.v), HUGEINT];
    case 'bytes':
      return [blobValue(Buffer.from(value.base64, 'base64')), BLOB];
    case 'decimal':
    case 'date':
    case 'time':
    case 'timestamp':
    case 'interval':
    case 'json':
    case 'other':
      return [value.v, VARCHAR];
    case 'array':
      return [JSON.stringify(value.v), VARCHAR];
    case 'binary':
    case 'large':
      throw suiteError('INVALID_INPUT', 'A shortened value cannot be bound; use the whole value');
  }
}

export function bindValues(params: readonly CellValue[] | undefined): Bound {
  const bound = (params ?? []).map(bindOne);
  return { values: bound.map(([value]) => value), types: bound.map(([, type]) => type) };
}
