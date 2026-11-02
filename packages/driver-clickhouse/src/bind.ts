import { suiteError, type CellValue } from '@suite/contracts';
import { findParameters } from '@suite/sql-tools';

// Values bound to `?` placeholders (WP 5.5 plan §2.8, parameterStyle 'questionMark'). Each `?` becomes ClickHouse's own
// typed substitution `{p<n>:<Type>}`, and its value travels as the URL parameter `param_p<n>`, written in ClickHouse's
// escaped text form here, so client-web's own formatting never touches it. ClickHouse converts a parameter to the
// column's type in comparisons and INSERT … VALUES. A `?` that is the ternary operator, or inside a string, a name or a
// `{name:Type}` substitution, isn't a placeholder (sql-tools' findParameters).

export interface Bound {
  sql: string;
  /** By name (`p1`, …), in the escaped text form a URL parameter takes. */
  params: Record<string, string>;
}

interface Typed {
  type: string;
  /** The value as the URL parameter's text, escaped. */
  url: string;
  /** The value as an element of an array literal. */
  element: string;
}

const INT128 = 2n ** 127n;
const INT256 = 2n ** 255n;
const UINT256 = 2n ** 256n;
const DECIMAL = /^-?\d+(?:\.(\d+))?$/;
const TIMESTAMP =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?\s*(Z|[+-]\d{2}(?::?\d{2})?)?$/i;
const MAX_DECIMAL_DIGITS = 76;

const invalid = (message: string) => suiteError('INVALID_INPUT', message);

/** A URL parameter's text in ClickHouse's escaped format: backslash escapes, `\N` alone is NULL. */
export function escapeParam(text: string): string {
  return text.replace(/[\\\t\n\r\0']/g, (char) =>
    char === '\t'
      ? '\\t'
      : char === '\n'
        ? '\\n'
        : char === '\r'
          ? '\\r'
          : char === '\0'
            ? '\\0'
            : `\\${char}`,
  );
}

const quoted = (text: string): string => `'${escapeParam(text)}'`;
const plain = (type: string, text: string): Typed => ({ type, url: text, element: text });
const textual = (type: string, text: string): Typed => ({
  type,
  url: escapeParam(text),
  element: quoted(text),
});

function bigintType(text: string): string {
  const value = BigInt(text);
  if (value >= -INT128 && value < INT128) return 'Int128';
  if (value >= -INT256 && value < INT256) return 'Int256';
  if (value > 0n && value < UINT256) return 'UInt256';
  throw invalid('An integer parameter is outside the 256-bit range ClickHouse has.');
}

function decimalType(text: string): string {
  const match = DECIMAL.exec(text);
  if (!match || text.replace(/[-.]/g, '').length > MAX_DECIMAL_DIGITS)
    throw invalid('A decimal parameter has at most 76 digits.');
  return `Decimal(${MAX_DECIMAL_DIGITS}, ${match[1]?.length ?? 0})`;
}

/**
 * A timestamp as UTC, with the value's own fraction digits as its scale, so a value up to 2299 fits (DateTime64(9)
 * ends in 2262): an offset is applied, a time without one is taken as UTC.
 */
function utcTimestamp(text: string): { scale: number; text: string } {
  const match = TIMESTAMP.exec(text.trim());
  if (!match) throw invalid('A timestamp parameter is written YYYY-MM-DD hh:mm:ss[.fraction][±hh:mm].');
  const [, y, mo, d, h, mi, s, fraction = '', zone = 'Z'] = match;
  const sign = zone.startsWith('-') ? -1 : 1;
  const digits = zone.toUpperCase() === 'Z' ? '' : zone.replace(/[^0-9]/g, '');
  const offsetMs = sign * (Number(digits.slice(0, 2) || 0) * 60 + Number(digits.slice(2, 4) || 0)) * 60_000;
  const at = new Date(
    Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s)) - offsetMs,
  );
  const seconds = at.toISOString().slice(0, 19).replace('T', ' ');
  return { scale: fraction.length, text: fraction === '' ? seconds : `${seconds}.${fraction}` };
}

/** Raw bytes as `\xHH` escapes, printable ASCII kept. */
function bytesText(base64: string): string {
  let out = '';
  for (const byte of Buffer.from(base64, 'base64'))
    out +=
      byte >= 0x20 && byte < 0x7f && byte !== 0x5c && byte !== 0x27
        ? String.fromCharCode(byte)
        : `\\x${byte.toString(16).padStart(2, '0')}`;
  return out;
}

/** One array type for every element: the widest integer, Float64 for numbers that mix, Nullable for NULLs. */
function common(elements: Typed[]): string {
  const types = new Set(elements.filter((e) => e.type !== 'Nullable(String)').map((e) => e.type));
  const nulls = elements.some((e) => e.type === 'Nullable(String)');
  let type: string;
  if (types.size === 0) type = 'String';
  else if (types.size === 1) type = [...types][0] ?? 'String';
  else if ([...types].every((t) => /^(?:U?Int\d+|Float64)$/.test(t)))
    type = types.has('Float64')
      ? 'Float64'
      : (['UInt256', 'Int256', 'Int128', 'Int64'].find((t) => types.has(t)) ?? 'Int64');
  else if ([...types].every((t) => t.startsWith('Decimal(')))
    type = `Decimal(${MAX_DECIMAL_DIGITS}, ${Math.max(...[...types].map((t) => Number(/, (\d+)\)/.exec(t)?.[1])))})`;
  else throw invalid('An array parameter’s values must share one type.');
  if (!nulls) return type;
  if (type.startsWith('Array(')) throw invalid('An array parameter can’t hold both arrays and NULLs.');
  return `Nullable(${type})`;
}

function typed(value: CellValue): Typed {
  if (value === null) return { type: 'Nullable(String)', url: '\\N', element: 'NULL' };
  if (typeof value === 'boolean') return plain('Bool', String(value));
  if (typeof value === 'number') {
    if (Number.isSafeInteger(value)) return plain('Int64', String(value));
    const text = Number.isNaN(value)
      ? 'nan'
      : value === Infinity
        ? 'inf'
        : value === -Infinity
          ? '-inf'
          : String(value);
    return plain('Float64', text);
  }
  if (typeof value === 'string') return textual('String', value);
  switch (value.$t) {
    case 'bigint':
      return plain(bigintType(value.v), value.v);
    case 'decimal':
      return plain(decimalType(value.v), value.v);
    case 'date':
      return textual('Date32', value.v);
    case 'timestamp': {
      const { scale, text } = utcTimestamp(value.v);
      return textual(`DateTime64(${scale}, 'UTC')`, text);
    }
    case 'bytes': {
      // Already escaped: each byte outside printable ASCII is `\xHH`.
      const text = bytesText(value.base64);
      return { type: 'String', url: text, element: `'${text}'` };
    }
    case 'array': {
      const elements = value.v.map(typed);
      const element = `[${elements.map((e) => e.element).join(',')}]`;
      return { type: `Array(${common(elements)})`, url: escapeParam(element), element };
    }
    case 'time':
    case 'interval':
    case 'json':
    case 'other':
      return textual('String', value.v);
    case 'binary':
    case 'large':
      throw invalid('A shortened value cannot be bound; use the whole value');
  }
}

export function bindParams(sql: string, params: readonly CellValue[]): Bound {
  const found = findParameters(sql, 'clickhouse', ['questionMark']).filter((p) => p.text === '?');
  if (found.length !== params.length)
    throw invalid(`The statement has ${found.length} placeholders, and ${params.length} values were given.`);
  if (found.length === 0) return { sql, params: {} };
  let text = sql;
  const bound: Record<string, string> = {};
  for (let i = found.length - 1; i >= 0; i--) {
    const placeholder = found[i];
    const value = params[i] ?? null;
    if (placeholder === undefined) continue;
    const t = typed(value);
    bound[`p${i + 1}`] = t.url;
    text = `${text.slice(0, placeholder.start)}{p${i + 1}:${t.type}}${text.slice(placeholder.end)}`;
  }
  return { sql: text, params: bound };
}
