import type { CellValue } from '@suite/contracts';

import type { GridColumn } from '../types';

// Cell rendering (WP 1.9 item 2, DATA-10): what a cell shows for each CellValue. Pure, so the grid can call it
// for every visible cell on every frame. Exact values (bigint, decimal, JSON numbers) are only ever handled as
// text: nothing here goes through Number or JSON.parse.

export interface FormattedCell {
  text: string;
  align: 'left' | 'right';
  /** One `is-*` class naming how the cell is styled. */
  className: string;
}

export interface FormatOptions {
  nullText?: string;
  /** Characters of text that reach the DOM; the full value lives in the row detail panel. */
  maxLength?: number;
}

/** Bytes of binary shown as hex before the ellipsis. */
const HEX_BYTES = 8;
const DEFAULT_MAX_LENGTH = 500;
const NUMERIC_KINDS = new Set(['number', 'bigint', 'decimal']);
/** Array elements that need quotes, as PostgreSQL writes them. */
const ARRAY_QUOTE = /[\s{},"\\]/;

export function formatSize(bytes: number): string {
  const units = ['KB', 'MB', 'GB', 'TB'];
  if (bytes < 1024) return `${bytes} B`;
  let size = bytes / 1024;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit++;
  }
  return `${size.toFixed(1)} ${units[unit]}`;
}

/** JSON text on one line: whitespace outside strings dropped, stopping once `max` characters are out. */
function compactJson(json: string, max: number): string {
  let out = '';
  let inString = false;
  let escaped = false;
  for (const ch of json) {
    if (out.length > max) break;
    if (inString) {
      if (ch === '\n') out += '↵';
      else out += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
    } else if (ch === '"') {
      inString = true;
      out += ch;
    } else if (ch !== ' ' && ch !== '\n' && ch !== '\r' && ch !== '\t') out += ch;
  }
  return out;
}

/** One line, at most `max` characters plus an ellipsis. */
function oneLine(text: string, max: number): string {
  const clipped = text.length > max ? text.slice(0, max) : text;
  const line = clipped.replace(/\r\n|\r|\n/g, '↵');
  return text.length > max ? `${line}…` : line;
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function binaryText(hex: string, size: number): string {
  const shown = hex.slice(0, HEX_BYTES * 2);
  const more = size > shown.length / 2;
  return `0x${shown}${more ? '…' : ''} (${formatSize(size)})`;
}

function base64Hex(base64: string): { hex: string; size: number } {
  const binary = atob(base64.slice(0, Math.ceil((HEX_BYTES + 2) / 3) * 4));
  let hex = '';
  for (let i = 0; i < Math.min(binary.length, HEX_BYTES); i++)
    hex += binary.charCodeAt(i).toString(16).padStart(2, '0');
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return { hex, size: (base64.length / 4) * 3 - padding };
}

function arrayElement(value: CellValue, nullText: string): string {
  if (value === null) return nullText;
  if (typeof value === 'string')
    return value === '' || ARRAY_QUOTE.test(value) || value.toUpperCase() === 'NULL'
      ? `"${value.replace(/["\\]/g, '\\$&')}"`
      : value;
  if (typeof value !== 'object') return String(value);
  if (value.$t === 'array') return arrayText(value.v, nullText);
  return valueText(value, nullText, Infinity);
}

function arrayText(items: readonly CellValue[], nullText: string): string {
  return `{${items.map((item) => arrayElement(item, nullText)).join(',')}}`;
}

/** The text of a non-null value, before truncation. */
function valueText(value: Exclude<CellValue, null>, nullText: string, max: number): string {
  if (typeof value !== 'object') return String(value);
  switch (value.$t) {
    case 'json':
      return compactJson(value.v, max);
    case 'binary':
      return binaryText(value.hex, value.size);
    case 'bytes': {
      const { hex, size } = base64Hex(value.base64);
      return binaryText(hex, size);
    }
    case 'large': {
      const preview =
        value.kind === 'json'
          ? compactJson(value.preview, max)
          : value.kind === 'binary'
            ? `0x${value.preview}`
            : oneLine(value.preview, max);
      return `${preview}… (${formatSize(value.size)})`;
    }
    case 'array':
      return arrayText(value.v, nullText);
    default:
      return value.v;
  }
}

const CLASS_BY_TAG: Record<string, string> = {
  bigint: 'is-number',
  decimal: 'is-number',
  json: 'is-json',
  binary: 'is-binary',
  bytes: 'is-binary',
  large: 'is-large',
  array: 'is-array',
  date: 'is-temporal',
  time: 'is-temporal',
  timestamp: 'is-temporal',
  interval: 'is-temporal',
  other: 'is-other',
};

export function formatCell(
  value: CellValue | undefined,
  column: Pick<GridColumn, 'kind'>,
  options: FormatOptions = {},
): FormattedCell {
  const { nullText = 'NULL', maxLength = DEFAULT_MAX_LENGTH } = options;
  const numericColumn = NUMERIC_KINDS.has(column.kind);
  if (value === undefined) return { text: '', align: 'left', className: 'is-loading' };
  if (value === null)
    return { text: nullText, align: numericColumn ? 'right' : 'left', className: 'is-null' };
  if (value === '') return { text: '', align: 'left', className: 'is-empty' };
  if (typeof value === 'number') return { text: String(value), align: 'right', className: 'is-number' };
  if (typeof value === 'boolean') return { text: String(value), align: 'left', className: 'is-boolean' };
  if (typeof value === 'string')
    return {
      text: oneLine(value, maxLength),
      align: numericColumn ? 'right' : 'left',
      className: numericColumn ? 'is-number' : 'is-text',
    };
  const className = CLASS_BY_TAG[value.$t] ?? 'is-text';
  return {
    text: clip(valueText(value, nullText, maxLength), maxLength),
    align: className === 'is-number' ? 'right' : 'left',
    className,
  };
}
