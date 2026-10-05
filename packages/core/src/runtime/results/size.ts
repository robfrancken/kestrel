import type { CellValue } from '@suite/contracts';

// Approximate sizes, cheap enough to run on every cell. `cellSize` estimates the serialized size of a value (what a
// window costs on the wire); `rowMemory` estimates what a row costs on the heap (UTF-16 strings plus overhead).

const SCALAR = 8;
const TAGGED = 24;

/** About how many bytes `value` takes when serialized. */
export function cellSize(value: CellValue): number {
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return SCALAR;
  if (typeof value === 'string') return value.length + 2;
  switch (value.$t) {
    case 'binary':
      return TAGGED + value.hex.length;
    case 'bytes':
      return TAGGED + value.base64.length;
    case 'array': {
      let size = TAGGED;
      for (const item of value.v) size += cellSize(item);
      return size;
    }
    case 'large':
      return TAGGED + value.preview.length;
    case 'other':
      return TAGGED + value.v.length + value.typeName.length;
    default:
      return TAGGED + value.v.length;
  }
}

/** About how many bytes `row` serializes to. */
export function rowSize(row: readonly CellValue[]): number {
  let size = 2;
  for (const value of row) size += cellSize(value) + 1;
  return size;
}

/** About how many heap bytes `row` holds. */
export function rowMemory(row: readonly CellValue[]): number {
  return 32 + 2 * rowSize(row);
}
