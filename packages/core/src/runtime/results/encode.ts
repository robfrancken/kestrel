import type { CellValue } from '@suite/contracts';

// How the spill tier stores values (spec 01 §4.3): cells as CellValue JSON that round-trips exactly, a sort key per
// cell that SQLite's BINARY collation orders correctly, and lower-cased text for the quick filter.

// ── Cell JSON ──────────────────────────────────────────────────────────────────────────────────────────────────────
// JSON has no NaN, ±Infinity or -0. Those numbers are written as { "$n": "NaN" } and restored on the way back; the
// reviver only runs when the text holds that marker, so ordinary rows parse at full speed.

const MARKER = '{"$n":';

const special = (n: number): boolean => !Number.isFinite(n) || Object.is(n, -0);

function needsMarker(value: CellValue): boolean {
  if (typeof value === 'number') return special(value);
  if (value !== null && typeof value === 'object' && value.$t === 'array') return value.v.some(needsMarker);
  return false;
}

function replacer(_key: string, value: unknown): unknown {
  return typeof value === 'number' && special(value)
    ? { $n: Object.is(value, -0) ? '-0' : String(value) }
    : value;
}

function reviver(_key: string, value: unknown): unknown {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    const marked = value as { $n?: unknown };
    if (typeof marked.$n === 'string' && Object.keys(value).length === 1) return Number(marked.$n);
  }
  return value;
}

function stringify(value: CellValue | CellValue[], marked: boolean): string {
  return marked ? JSON.stringify(value, replacer) : JSON.stringify(value);
}

function parse<T>(text: string): T {
  return (text.includes(MARKER) ? JSON.parse(text, reviver) : JSON.parse(text)) as T;
}

export const encodeCell = (value: CellValue): string => stringify(value, needsMarker(value));

export const decodeCell = (text: string): CellValue => parse<CellValue>(text);

export const encodeRow = (row: readonly CellValue[]): string =>
  stringify(row as CellValue[], row.some(needsMarker));

export const decodeRow = (text: string): CellValue[] => parse<CellValue[]>(text);

// ── Sort keys ──────────────────────────────────────────────────────────────────────────────────────────────────────
// A key is a class digit plus an encoding that sorts as UTF-8 bytes: '1' numbers (and booleans), '2' text-like values,
// '3' binary, '4' arrays. Null values have a null key, which SQLite sorts first.
//
// Numbers use an exact decimal encoding: value = ±0.DIGITS × 10^E. Positive: 'c' + E (offset, 10 digits) + DIGITS.
// Negative: 'a' + complemented E + complemented DIGITS + '~', so larger magnitudes sort lower. Zero is 'b'; -∞ '0',
// +∞ 'y' and NaN 'z' (after every number, as Postgres orders it).

const EXP_OFFSET = 5_000_000_000;
const EXP_MAX = 9_999_999_999;
const DECIMAL = /^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/;

function exponent(e: number): string {
  return String(e).padStart(10, '0');
}

/** The numeric key for a decimal string, or null when it isn't one. */
function decimalKey(text: string): string | null {
  const trimmed = text.trim();
  if (/^[+]?(infinity|inf)$/i.test(trimmed)) return '1y';
  if (/^-(infinity|inf)$/i.test(trimmed)) return '10';
  if (/^nan$/i.test(trimmed)) return '1z';
  const match = DECIMAL.exec(trimmed);
  if (!match) return null;
  const [, sign, int = '', frac = '', exp = '0'] = match;
  if (int === '' && frac === '') return null;
  let digits = int + frac;
  let point = int.length + Number(exp);
  const lead = digits.length - digits.replace(/^0+/, '').length;
  digits = digits.slice(lead).replace(/0+$/, '');
  point -= lead;
  if (digits === '') return '1b';
  return sign === '-' ? negativeKey(digits, point) : positiveKey(digits, point);
}

const positiveKey = (digits: string, point: number): string => `1c${exponent(point + EXP_OFFSET)}${digits}`;

function negativeKey(digits: string, point: number): string {
  let complement = '';
  for (let i = 0; i < digits.length; i++) complement += String(9 - Number(digits[i]));
  return `1a${exponent(EXP_MAX - (point + EXP_OFFSET))}${complement}~`;
}

function numberKey(n: number): string {
  if (Number.isNaN(n)) return '1z';
  if (n === Infinity) return '1y';
  if (n === -Infinity) return '10';
  if (n === 0) return '1b';
  if (Number.isSafeInteger(n)) {
    // The common case, without parsing: |n| = 0.DIGITS × 10^(number of digits).
    const text = String(Math.abs(n));
    return n > 0
      ? positiveKey(text.replace(/0+$/, ''), text.length)
      : negativeKey(text.replace(/0+$/, ''), text.length);
  }
  return decimalKey(n.toExponential()) ?? '1b';
}

const TIMESTAMP =
  /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2})(\.\d+)?)?\s*(Z|[+-]\d{2}(?::?\d{2})?)$/i;

/** A time-zoned timestamp as 'YYYY-MM-DD HH:MM:SS.ffffff' in UTC, or null when it can't be parsed. */
function utcTimestamp(text: string): string | null {
  const m = TIMESTAMP.exec(text.trim());
  if (!m) return null;
  const [, y, mo, d, h, mi, s = '00', frac = '', zone = 'Z'] = m;
  let offset = 0;
  if (zone.toUpperCase() !== 'Z') {
    const sign = zone.startsWith('-') ? -1 : 1;
    const digits = zone.slice(1).replace(':', '');
    offset = sign * (Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2) || '0'));
  }
  const at = new Date(
    Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi) - offset, Number(s)),
  );
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  const fraction = (frac.slice(1) + '000000').slice(0, Math.max(6, frac.length - 1));
  return (
    `${pad(at.getUTCFullYear(), 4)}-${pad(at.getUTCMonth() + 1)}-${pad(at.getUTCDate())} ` +
    `${pad(at.getUTCHours())}:${pad(at.getUTCMinutes())}:${pad(at.getUTCSeconds())}.${fraction}`
  );
}

const BINARY_KEY_BYTES = 64;

/** The sort key of `value`; null for null. */
export function sortKey(value: CellValue): string | null {
  if (value === null) return null;
  if (typeof value === 'number') return numberKey(value);
  if (typeof value === 'boolean') return value ? numberKey(1) : '1b';
  if (typeof value === 'string') return `2${value}`;
  switch (value.$t) {
    case 'bigint':
    case 'decimal':
      return decimalKey(value.v) ?? `2${value.v}`;
    case 'timestamp':
      return `2${(value.tz ? utcTimestamp(value.v) : null) ?? value.v}`;
    case 'binary':
      return `3${value.hex}`;
    case 'bytes':
      return `3${Buffer.from(value.base64.slice(0, (BINARY_KEY_BYTES / 3) * 4 + 4), 'base64')
        .subarray(0, BINARY_KEY_BYTES)
        .toString('hex')}`;
    case 'array':
      return `4${encodeCell(value)}`;
    case 'large':
      return `2${value.preview}`;
    default:
      return `2${value.v}`;
  }
}

// ── Quick-filter text ─────────────────────────────────────────────────────────────────────────────────────────────

/** Separates cells so a filter never matches across two of them. */
export const CELL_SEPARATOR = '\u001f';

/** The text a cell shows, for searching. */
export function cellText(value: CellValue): string {
  if (value === null) return '';
  if (typeof value !== 'object') return String(value);
  switch (value.$t) {
    case 'binary':
      return `\\x${value.hex}`;
    case 'bytes':
      return `\\x${Buffer.from(value.base64, 'base64').subarray(0, BINARY_KEY_BYTES).toString('hex')}`;
    case 'array':
      return JSON.stringify(value.v);
    case 'large':
      return value.preview;
    default:
      return value.v;
  }
}

/** The lower-cased text of every cell in `row`, for the quick filter. */
export function filterText(row: readonly CellValue[]): string {
  let text = '';
  for (let i = 0; i < row.length; i++) {
    if (i > 0) text += CELL_SEPARATOR;
    text += cellText(row[i] ?? null);
  }
  return text.toLowerCase();
}
