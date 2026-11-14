import { suiteError, type CellValue, type TaggedValue } from '@suite/contracts';
import { findParameters } from '@suite/sql-tools';

import type { TdsParam, TdsType } from './tds-port';
import { dateText, timestampText } from './text-forms';

// Bound parameters (WP 5.3 plan §2.7): the core rewrites the user's placeholders to `?`, and the driver names them
// `@__p1…` for sp_executesql, each with a tedious type. Exact values (decimals, dates, timestamps) go as text, which
// the server converts to the column's type: tedious's Decimal and DateTime would pass through a JS number or Date.

const unbindable = (message: string) =>
  suiteError('INVALID_INPUT', message, { data: { reason: 'unbindableValue' } });

const INT32 = 2 ** 31;

function tagged(value: TaggedValue): [TdsType, unknown] {
  switch (value.$t) {
    case 'bigint':
      return ['BigInt', value.v];
    case 'date':
      // `YYYYMMDD` reads the same under every DATEFORMAT and LANGUAGE.
      return ['NVarChar', dateText(value.v)];
    case 'timestamp':
      return ['NVarChar', timestampText(value.v)];
    case 'bytes':
      return ['VarBinary', Buffer.from(value.base64, 'base64')];
    case 'decimal':
    case 'time':
    case 'json':
    case 'other':
      return ['NVarChar', value.v];
    case 'binary':
      throw unbindable('Only the first bytes of this binary value are known, so it cannot be bound.');
    case 'large':
      throw unbindable('Only a preview of this value is loaded, so it cannot be bound.');
    default:
      throw unbindable(`SQL Server has no parameter type for a ${value.$t} value.`);
  }
}

function typed(value: CellValue): [TdsType, unknown] {
  if (value === null) return ['NVarChar', null];
  if (typeof value === 'boolean') return ['Bit', value];
  if (typeof value === 'string') return ['NVarChar', value];
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw unbindable(`SQL Server has no value for ${String(value)}.`);
    if (!Number.isInteger(value)) return ['Float', value];
    return value >= -INT32 && value < INT32 ? ['Int', value] : ['BigInt', value];
  }
  return tagged(value);
}

/** The statement with its `?` placeholders named `@__p1…`, and their typed values, in order. */
export function bindParams(sql: string, values: readonly CellValue[]): { sql: string; params: TdsParam[] } {
  const found = findParameters(sql, 'sqlserver', ['questionMark']);
  if (found.length !== values.length)
    throw suiteError(
      'INVALID_INPUT',
      `The statement has ${found.length} parameters, and ${values.length} value${values.length === 1 ? ' was' : 's were'} given`,
    );
  let text = '';
  let from = 0;
  const params = found.map((placeholder, i): TdsParam => {
    const name = `__p${i + 1}`;
    text += `${sql.slice(from, placeholder.start)}@${name}`;
    from = placeholder.end;
    const [type, value] = typed(values[i] ?? null);
    return { name, type, value };
  });
  return { sql: text + sql.slice(from), params };
}
