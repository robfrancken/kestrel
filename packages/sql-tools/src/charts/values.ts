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

const WALL_CLOCK = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?)?/;

/**
 * A date or timestamp placed by its wall-clock text, read as UTC (any offset or zone after it is ignored, so the axis
 * says what the grid says): UTC milliseconds. Null for anything else, and for what the text can't place: `infinity`,
 * BC dates, MySQL's zero dates, or a day the month doesn't have.
 */
export function toTime(value: CellValue): number | null {
  if (value === null || typeof value !== 'object') return null;
  if (value.$t !== 'date' && value.$t !== 'timestamp') return null;
  if (/\bBC\s*$/i.test(value.v)) return null;
  const match = WALL_CLOCK.exec(value.v);
  if (!match) return null;
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map((part) => Number(part ?? 0)) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const ms = Number((match[7] ?? '').padEnd(3, '0').slice(0, 3));
  if (year < 1 || hour > 23 || minute > 59 || second > 59) return null;
  // Date.UTC reads years 0–99 as 1900–1999, so the year is set on its own.
  const date = new Date(Date.UTC(2000, month - 1, day, hour, minute, second, ms));
  date.setUTCFullYear(year);
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return date.getTime();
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
