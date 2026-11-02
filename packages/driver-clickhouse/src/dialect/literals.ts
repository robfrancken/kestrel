import { suiteError, type CellValue, type EditValue } from '@suite/contracts';

import { stringLiteral } from './quote';

// Literals (WP 5.5 plan §2.13). Bigints and decimals are quoted: ClickHouse converts a string to the column's type,
// while a bare `1.5` is a Float64, which it won't compare with a Decimal. Timestamps go through
// parseDateTime64BestEffort, which reads an offset, at their own scale; bytes through unhex.

function number(value: number): string {
  if (Number.isNaN(value)) return 'nan';
  if (value === Infinity) return 'inf';
  if (value === -Infinity) return '-inf';
  return String(value);
}

/** A timestamp's own fraction digits, at most 9: DateTime64(9) ends in 2262, a smaller scale in 2299. */
const scaleOf = (timestamp: string): number => Math.min(/:\d{2}\.(\d+)/.exec(timestamp)?.[1]?.length ?? 0, 9);

function cell(value: CellValue): string {
  if (value === null) return 'NULL';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return number(value);
  if (typeof value === 'string') return stringLiteral(value);
  switch (value.$t) {
    case 'bigint':
    case 'decimal':
    case 'date':
    case 'time':
    case 'interval':
    case 'json':
    case 'other':
      return stringLiteral(value.v);
    case 'timestamp':
      return `parseDateTime64BestEffort(${stringLiteral(value.v)}, ${scaleOf(value.v)})`;
    case 'bytes':
      return `unhex('${Buffer.from(value.base64, 'base64').toString('hex')}')`;
    case 'array':
      return `[${value.v.map(cell).join(', ')}]`;
    case 'binary':
    case 'large':
      throw suiteError(
        'INVALID_INPUT',
        'A shortened value cannot be written as a literal; use the whole value',
      );
  }
}

export function literal(value: EditValue): string {
  if (value !== null && typeof value === 'object' && '$default' in value) return 'DEFAULT';
  return cell(value);
}
