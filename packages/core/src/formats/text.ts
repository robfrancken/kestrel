import type { CellValue } from '@suite/contracts';

// How values read as text in TSV, CSV and Markdown, and as JSON values.

const hexOf = (base64: string): string => Buffer.from(base64, 'base64').toString('hex');

/** The text a database client shows for `value`; null is empty. */
export function textOf(value: CellValue): string {
  if (value === null) return '';
  if (typeof value !== 'object') return String(value);
  switch (value.$t) {
    case 'binary':
      return `\\x${value.hex}`;
    case 'bytes':
      return `\\x${hexOf(value.base64)}`;
    case 'array':
      return JSON.stringify(value.v.map(jsonValue));
    case 'large':
      return value.preview;
    default:
      return value.v;
  }
}

/** `value` as a JSON value: exact numbers as strings, json parsed, binary as \x hex, non-finite numbers as text. */
export function jsonValue(value: CellValue): unknown {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : String(value);
  switch (value.$t) {
    case 'json':
      try {
        return JSON.parse(value.v) as unknown;
      } catch {
        return value.v;
      }
    case 'array':
      return value.v.map(jsonValue);
    default:
      return textOf(value);
  }
}
