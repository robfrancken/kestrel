import { parse as parseArray } from 'postgres-array';
import type { CellValue } from '@suite/contracts';

import type { PgType } from './types';

// Raw Postgres text → CellValue (spec 02 §2.5 and §7.3, WP 1.1 item 2). Every type arrives as the server's text;
// nothing is converted in a way that loses digits or shifts time.

export function toCellValue(raw: string | null, type: PgType): CellValue {
  if (raw === null) return null;
  switch (type.kind) {
    case 'number': {
      const number = Number(raw);
      return Number.isFinite(number) ? number : { $t: 'other', v: raw, typeName: type.name };
    }
    case 'bigint': {
      const number = Number(raw);
      return Number.isSafeInteger(number) ? number : { $t: 'bigint', v: raw };
    }
    case 'decimal':
      return { $t: 'decimal', v: raw };
    case 'boolean':
      return raw === 't' || raw === 'true';
    case 'text':
    case 'uuid':
    case 'enum':
      return raw;
    case 'json':
      return { $t: 'json', v: raw };
    case 'binary':
      // Redshift's VARBYTE prints plain hex (WP 5.6).
      return type.base === 'varbyte'
        ? { $t: 'bytes', base64: Buffer.from(raw, 'hex').toString('base64') }
        : binaryValue(raw);
    case 'date':
      return { $t: 'date', v: raw };
    case 'time':
      return { $t: 'time', v: raw };
    case 'timestamp':
      return type.base === 'timestamptz'
        ? { $t: 'timestamp', v: normalizeTimestamptz(raw), tz: true }
        : { $t: 'timestamp', v: raw, tz: false };
    case 'interval':
      return { $t: 'interval', v: raw };
    case 'array':
      return arrayValue(raw, type);
    default:
      return { $t: 'other', v: raw, typeName: type.name };
  }
}

type Nested = (string | null | Nested)[];

function arrayValue(raw: string, type: PgType): CellValue {
  const element = type.element;
  if (!element) return { $t: 'other', v: raw, typeName: type.name };
  let parsed: Nested;
  try {
    parsed = parseArray(raw);
  } catch {
    return { $t: 'other', v: raw, typeName: type.name };
  }
  const tag = (items: Nested): CellValue => ({
    $t: 'array',
    v: items.map((item) => (Array.isArray(item) ? tag(item) : toCellValue(item, element))),
  });
  return tag(parsed);
}

/**
 * `\x…` (hex output) or the escape format, with every byte as `bytes`: the core's result store keeps it for
 * results.cell and shows the grid a preview.
 */
function binaryValue(raw: string): CellValue {
  if (raw.startsWith('\\x'))
    return { $t: 'bytes', base64: Buffer.from(raw.slice(2), 'hex').toString('base64') };
  const bytes: number[] = [];
  for (let i = 0; i < raw.length;) {
    if (raw[i] === '\\' && raw[i + 1] === '\\') {
      bytes.push(0x5c);
      i += 2;
    } else if (raw[i] === '\\' && /^[0-7]{3}$/.test(raw.slice(i + 1, i + 4))) {
      bytes.push(parseInt(raw.slice(i + 1, i + 4), 8));
      i += 4;
    } else {
      for (const byte of Buffer.from(raw[i] ?? '', 'utf8')) bytes.push(byte);
      i += 1;
    }
  }
  return { $t: 'bytes', base64: Buffer.from(bytes).toString('base64') };
}

const TIMESTAMPTZ =
  /^(\d{4,})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})(\.\d+)?([+-])(\d{2})(?::(\d{2}))?(?::(\d{2}))?( BC)?$/;
const DAY_SECONDS = 86_400;

/**
 * Rewrites a timestamptz in ISO output to UTC (`…+00`), so the value doesn't depend on the session's TimeZone
 * (WP 1.1 acceptance criterion 2). The fractional digits are kept as they are. Anything else (infinity, another
 * DateStyle) is returned unchanged.
 */
export function normalizeTimestamptz(raw: string): string {
  const m = TIMESTAMPTZ.exec(raw);
  if (!m) return raw;
  const [, y, mo, d, h, mi, s, fraction = '', sign, oh, om = '0', os = '0', bc] = m;
  const year = bc ? 1 - Number(y) : Number(y);
  const offset = (sign === '-' ? -1 : 1) * (Number(oh) * 3600 + Number(om) * 60 + Number(os));
  if (offset === 0) return raw;
  let days = daysFromCivil(year, Number(mo), Number(d));
  let seconds = Number(h) * 3600 + Number(mi) * 60 + Number(s) - offset;
  days += Math.floor(seconds / DAY_SECONDS);
  seconds = ((seconds % DAY_SECONDS) + DAY_SECONDS) % DAY_SECONDS;
  const date = civilFromDays(days);
  const shownYear = date.year <= 0 ? 1 - date.year : date.year;
  const two = (n: number) => String(n).padStart(2, '0');
  const time = `${two(Math.floor(seconds / 3600))}:${two(Math.floor(seconds / 60) % 60)}:${two(seconds % 60)}`;
  return `${String(shownYear).padStart(4, '0')}-${two(date.month)}-${two(date.day)} ${time}${fraction}+00${date.year <= 0 ? ' BC' : ''}`;
}

/** Days since 1970-01-01 in the proleptic Gregorian calendar (astronomical years: 1 BC is year 0). */
function daysFromCivil(year: number, month: number, day: number): number {
  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const doy = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

function civilFromDays(days: number): { year: number; month: number; day: number } {
  const z = days + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor(
    (doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365,
  );
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const day = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const month = mp + (mp < 10 ? 3 : -9);
  return { year: yoe + era * 400 + (month <= 2 ? 1 : 0), month, day };
}
