import type { CellValue, EditValue } from '@suite/contracts';

import type { GridColumn } from '../types';

// Editing (WP 1.9 item 6): typed text becomes the EditValue for the column's kind, or an error that blocks the
// commit. Pure. Values are never coerced lossily: bigint and decimal stay exact text and never go through
// Number, JSON keeps its raw text (parsed only to check it), and an integer too big for a double in a `number`
// column becomes a bigint.

export type EditColumn = Pick<GridColumn, 'kind' | 'typeName'> &
  Partial<Pick<GridColumn, 'enumValues' | 'nullable'>>;

export type ValidationError =
  'required' | 'number' | 'integer' | 'decimal' | 'boolean' | 'enum' | 'date' | 'time' | 'timestamp' | 'json';

export type Validation = { ok: true; value: EditValue } | { ok: false; error: ValidationError };

/** Which in-cell editor a cell opens; null when the grid doesn't edit it (row detail does, DATA-8). */
export type EditorKind = 'text' | 'number' | 'boolean' | 'enum' | 'datetime' | 'popover';

/** Text longer than this, or with a line break, opens the popover editor instead of the one-line input. */
const LONG_TEXT = 100;

const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const INTEGER = /^([+-]?)(\d+)$/;
const DECIMAL = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME =
  /^(?:(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,6})?)?|24:00(?::00(?:\.0{1,6})?)?)(?:Z|[+-]\d{2}(?::?\d{2})?)?$/;
const TIMESTAMP = /^(\d{4}-\d{2}-\d{2})(?:[ T](.+))?$/;
/** timestamptz, timestamptz(3), timestamp with time zone; not "timestamp without time zone". */
const TIME_ZONE_TYPE = /tz\b|tz\(|with time zone/i;
/** The largest safe integer's digits: a bigint inside ±(2^53 − 1) is a plain number (02 §2.5). */
const MAX_SAFE_DIGITS = '9007199254740991';

/** An integer's exact value: a number when it is safe, else a tagged bigint. Decided on the digits, not Number. */
function integerValue(sign: string, digits: string): EditValue {
  const text = canonicalInteger(sign, digits);
  const magnitude = text.replace('-', '');
  const safe =
    magnitude.length < MAX_SAFE_DIGITS.length ||
    (magnitude.length === MAX_SAFE_DIGITS.length && magnitude <= MAX_SAFE_DIGITS);
  return safe ? parseInt(text, 10) : { $t: 'bigint', v: text };
}

const OK = (value: EditValue): Validation => ({ ok: true, value });
const FAIL = (error: ValidationError): Validation => ({ ok: false, error });

function validDate(text: string): boolean {
  const match = DATE.exec(text);
  if (!match) return false;
  const [year, month, day] = [parseInt(match[1]!, 10), parseInt(match[2]!, 10), parseInt(match[3]!, 10)];
  if (month < 1 || month > 12 || day < 1) return false;
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]!;
  return day <= days;
}

/** An integer's canonical text: no plus sign, no leading zeros, no negative zero. */
function canonicalInteger(sign: string, digits: string): string {
  const trimmed = digits.replace(/^0+(?=\d)/, '');
  return sign === '-' && trimmed !== '0' ? `-${trimmed}` : trimmed;
}

const BOOLEANS: Record<string, boolean> = {
  true: true,
  t: true,
  '1': true,
  yes: true,
  false: false,
  f: false,
  '0': false,
  no: false,
};

/** `current` is the value being edited, when there is one: it decides details the type name can't (a timestamp's tz). */
export function validate(column: EditColumn, text: string, current?: CellValue): Validation {
  if (column.kind === 'text' || column.kind === 'uuid') return OK(text);
  const trimmed = text.trim();
  if (trimmed === '') return column.nullable === false ? FAIL('required') : OK(null);
  switch (column.kind) {
    case 'number': {
      if (!NUMBER.test(trimmed)) return FAIL('number');
      const integer = INTEGER.exec(trimmed);
      const value = Number(trimmed);
      if (integer && !Number.isSafeInteger(value))
        return OK({ $t: 'bigint', v: canonicalInteger(integer[1]!, integer[2]!) });
      return Number.isFinite(value) ? OK(value) : FAIL('number');
    }
    case 'bigint': {
      const integer = INTEGER.exec(trimmed);
      return integer ? OK(integerValue(integer[1]!, integer[2]!)) : FAIL('integer');
    }
    case 'decimal':
      return DECIMAL.test(trimmed) ? OK({ $t: 'decimal', v: trimmed }) : FAIL('decimal');
    case 'boolean': {
      const value = BOOLEANS[trimmed.toLowerCase()];
      return value === undefined ? FAIL('boolean') : OK(value);
    }
    case 'enum':
      return !column.enumValues?.length || column.enumValues.includes(text) ? OK(text) : FAIL('enum');
    case 'date':
      return validDate(trimmed) ? OK({ $t: 'date', v: trimmed }) : FAIL('date');
    case 'time':
      return TIME.test(trimmed) ? OK({ $t: 'time', v: trimmed }) : FAIL('time');
    case 'timestamp': {
      const match = TIMESTAMP.exec(trimmed);
      if (!match || !validDate(match[1]!) || (match[2] !== undefined && !TIME.test(match[2])))
        return FAIL('timestamp');
      const tz =
        current !== null && typeof current === 'object' && current.$t === 'timestamp'
          ? current.tz
          : TIME_ZONE_TYPE.test(column.typeName);
      return OK({ $t: 'timestamp', v: trimmed, tz });
    }
    case 'json':
      try {
        JSON.parse(text);
        return OK({ $t: 'json', v: text });
      } catch {
        return FAIL('json');
      }
    case 'interval':
      return OK({ $t: 'interval', v: trimmed });
    default:
      return OK({ $t: 'other', v: text, typeName: column.typeName });
  }
}

/** The text an editor starts from. */
export function editText(value: CellValue | undefined): string {
  if (value === null || value === undefined) return '';
  if (typeof value !== 'object') return String(value);
  return 'v' in value && typeof value.v === 'string' ? value.v : '';
}

/** Large values, binary data and arrays are edited in the row detail panel (DATA-8), never in the cell. */
export function isEditableValue(value: CellValue | undefined): boolean {
  if (value === null || typeof value !== 'object') return true;
  return !['large', 'bytes', 'binary', 'array'].includes(value.$t);
}

export function editorKind(column: EditColumn, value: CellValue | undefined): EditorKind | null {
  switch (column.kind) {
    case 'binary':
    case 'array':
      return null;
    case 'json':
      return 'popover';
    case 'number':
    case 'bigint':
    case 'decimal':
      return 'number';
    case 'boolean':
      return 'boolean';
    case 'enum':
      return column.enumValues?.length ? 'enum' : 'text';
    case 'date':
    case 'time':
    case 'timestamp':
      return 'datetime';
    default: {
      const text = editText(value);
      return text.length > LONG_TEXT || /[\r\n]/.test(text) ? 'popover' : 'text';
    }
  }
}
