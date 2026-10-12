import type { EditValue } from '@suite/contracts';

import type { EditColumn } from './store';

// Pasted text → EditValue by column kind (WP 2.2 item 6). Values are never coerced lossily: bigint and decimal stay
// exact text, JSON keeps the text it was given (parsed only to check it), dates and times are never parsed into a
// Date. Empty text is the empty string in a text column and NULL elsewhere (an error when the column is NOT NULL).

export type PasteErrorCode =
  'required' | 'invalidNumber' | 'invalidBoolean' | 'invalidJson' | 'invalidEnum' | 'unsupported';

export interface PasteError {
  row: number;
  column: string;
  message: PasteErrorCode;
}

export type ParsedCell = { value: EditValue } | { error: PasteErrorCode };

const INTEGER = /^[+-]?\d+$/;
const NUMERIC = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
const TRUE = new Set(['true', 't', '1', 'yes', 'y', 'on']);
const FALSE = new Set(['false', 'f', '0', 'no', 'n', 'off']);
const TIME_ZONE = /(tz|with time zone)/i;

const TEXTUAL = new Set<EditColumn['kind']>(['text', 'uuid', 'other']);

export function parseCellText(
  text: string,
  column: Pick<EditColumn, 'kind' | 'nullable' | 'typeName' | 'enumValues'>,
): ParsedCell {
  if (text === '' && !TEXTUAL.has(column.kind) && column.kind !== 'enum')
    return column.nullable === false ? { error: 'required' } : { value: null };
  const trimmed = text.trim();
  switch (column.kind) {
    case 'number':
      if (INTEGER.test(trimmed)) {
        const n = Number(trimmed);
        return Number.isSafeInteger(n)
          ? { value: n }
          : { value: { $t: 'bigint', v: trimmed.replace(/^\+/, '') } };
      }
      return NUMERIC.test(trimmed) ? { value: Number(trimmed) } : { error: 'invalidNumber' };
    case 'bigint':
      return INTEGER.test(trimmed)
        ? { value: { $t: 'bigint', v: trimmed.replace(/^\+/, '') } }
        : { error: 'invalidNumber' };
    case 'decimal':
      return NUMERIC.test(trimmed) ? { value: { $t: 'decimal', v: trimmed } } : { error: 'invalidNumber' };
    case 'boolean': {
      const lower = trimmed.toLowerCase();
      if (TRUE.has(lower)) return { value: true };
      if (FALSE.has(lower)) return { value: false };
      return { error: 'invalidBoolean' };
    }
    case 'json':
      try {
        JSON.parse(text);
        return { value: { $t: 'json', v: text } };
      } catch {
        return { error: 'invalidJson' };
      }
    case 'date':
      return { value: { $t: 'date', v: trimmed } };
    case 'time':
      return { value: { $t: 'time', v: trimmed } };
    case 'interval':
      return { value: { $t: 'interval', v: trimmed } };
    case 'timestamp':
      return { value: { $t: 'timestamp', v: trimmed, tz: TIME_ZONE.test(column.typeName ?? '') } };
    case 'enum':
      if (text === '' && column.nullable !== false && !column.enumValues?.includes(''))
        return { value: null };
      return !column.enumValues || column.enumValues.includes(text)
        ? { value: text }
        : { error: 'invalidEnum' };
    case 'binary':
    case 'array':
      return { error: 'unsupported' };
    default:
      return { value: text };
  }
}
