import { CHART_LABEL_MAX_LENGTH, type CellValue } from '@suite/contracts';

// How a chart reads one cell (WP 5.15 plan §2.2): as a number, a time or a category label. The core, the mock and the
// app read cells the same way, so they all draw the same chart from the same rows.

/** A finite double from a number, bigint or decimal; null for anything else, NaN and the infinities included. */
export function toNumber(value: CellValue): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (value === null || typeof value !== 'object') return null;
  if (value.$t !== 'bigint' && value.$t !== 'decimal') return null;
  if (value.v.trim() === '') return null;
  const n = Number(value.v);
  return Number.isFinite(n) ? n : null;
}

/** Days from 1970-01-01 to a proleptic Gregorian date (Howard Hinnant's days_from_civil), for any year from 1. */
function daysFromCivil(year: number, month: number, day: number): number {
  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yearOfEra = y - era * 400;
  const dayOfYear = Math.floor((153 * ((month + 9) % 12) + 2) / 5) + day - 1;
  const dayOfEra = yearOfEra * 365 + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100) + dayOfYear;
  return era * 146_097 + dayOfEra - 719_468;
}

const daysIn = (year: number, month: number): number =>
  month === 2
    ? (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
      ? 29
      : 28
    : month === 4 || month === 6 || month === 9 || month === 11
      ? 30
      : 31;

/** The number in `text` from `at` for `length` digits, or -1 when one isn't a digit. */
function digits(text: string, at: number, length: number): number {
  let n = 0;
  for (let i = at; i < at + length; i++) {
    const code = text.charCodeAt(i) - 48; // NaN past the end
    if (!(code >= 0 && code <= 9)) return -1;
    n = n * 10 + code;
  }
  return n;
}

/**
 * A date or timestamp placed by its wall-clock text, read as UTC (any offset or zone after it is ignored, so the axis
 * says what the grid says): UTC milliseconds. Null for anything else, and for what the text can't place: `infinity`,
 * BC dates, MySQL's zero dates, or a day the month doesn't have. It reads the digits by hand: a chart reads one per
 * row of results that can have a million.
 */
export function toTime(value: CellValue): number | null {
  if (value === null || typeof value !== 'object') return null;
  if (value.$t !== 'date' && value.$t !== 'timestamp') return null;
  const text = value.v;
  if (/BC\s*$/i.test(text.slice(-4))) return null;
  // YYYY-MM-DD, then optionally [ T]HH:MM, :SS and .fraction.
  const [year, month, day] = [digits(text, 0, 4), digits(text, 5, 2), digits(text, 8, 2)];
  if (text.charCodeAt(4) !== 45 || text.charCodeAt(7) !== 45 || year < 1 || month < 1 || month > 12) return null;
  if (day < 1 || day > daysIn(year, month)) return null;
  let ms = daysFromCivil(year, month, day) * 86_400_000;
  const separator = text.charCodeAt(10);
  if (separator !== 32 && separator !== 84) return ms; // ' ' or 'T'; anything else (none) is the date alone
  const hour = digits(text, 11, 2);
  const minute = text.charCodeAt(13) === 58 ? digits(text, 14, 2) : -1;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  ms += hour * 3_600_000 + minute * 60_000;
  if (text.charCodeAt(16) !== 58) return ms;
  const second = digits(text, 17, 2);
  if (second < 0 || second > 59) return null;
  ms += second * 1_000;
  if (text.charCodeAt(19) !== 46) return ms;
  let fraction = 0;
  for (let i = 20, scale = 100; i < 29 && scale >= 1; i++, scale /= 10) {
    const code = text.charCodeAt(i) - 48;
    if (!(code >= 0 && code <= 9)) break;
    fraction += code * scale;
  }
  return ms + fraction;
}

/** A label cut to CHART_LABEL_MAX_LENGTH, ending in "…", without splitting a surrogate pair. */
function cut(text: string): string {
  if (text.length <= CHART_LABEL_MAX_LENGTH) return text;
  let head = text.slice(0, CHART_LABEL_MAX_LENGTH - 1);
  const last = head.charCodeAt(head.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) head = head.slice(0, -1);
  return `${head}…`;
}

function text(value: Exclude<CellValue, null>): string {
  if (typeof value !== 'object') return String(value);
  switch (value.$t) {
    case 'binary':
      return `\\x${value.hex}`;
    case 'bytes':
      return value.base64;
    case 'large':
      return value.preview;
    case 'array':
      return `{${value.v.map((item) => (item === null ? 'NULL' : text(item))).join(',')}}`;
    default:
      return value.v;
  }
}

/**
 * The category a cell falls in: its text as the grid shows it, cut to CHART_LABEL_MAX_LENGTH; null for SQL NULL.
 * The text is the database's: whoever shows it escapes it.
 */
export function toCategory(value: CellValue): string | null {
  return value === null ? null : cut(text(value));
}
