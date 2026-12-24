import type { EngineId } from '@suite/contracts';

// Column type inference for CSV imports (WP 2.5 item 3): integer, bigint, decimal, boolean, date, timestamp, JSON,
// else text, written in the target engine's type names. NULLs don't vote. A decimal type that can't hold every digit
// would round the values on the way in, so those columns are text (hunt 8 F4).

type Kind =
  'integer' | 'bigint' | 'decimal' | 'boolean' | 'date' | 'timestamp' | 'timestamptz' | 'json' | 'text';

const INTEGER = /^[+-]?(0|[1-9]\d*)$/;
const DECIMAL = /^[+-]?(0|[1-9]\d*)\.(\d+)$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIMESTAMP =
  /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,6}))?)?(Z|[+-]\d{2}(?::?\d{2})?)?$/;
const INT32 = 2_147_483_647n;
const INT64 = 9_223_372_036_854_775_807n;

function validDate(y: string, m: string, d: string): boolean {
  const date = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  return (
    date.getUTCFullYear() === Number(y) &&
    date.getUTCMonth() === Number(m) - 1 &&
    date.getUTCDate() === Number(d)
  );
}

interface Facts {
  kind: Kind;
  /** decimal: digits before and after the point. */
  digits?: number;
  scale?: number;
  /** timestamp: fractional-second digits. */
  fraction?: number;
}

function factsOf(value: string): Facts {
  if (INTEGER.test(value)) {
    const n = BigInt(value);
    const abs = n < 0n ? -n : n;
    if (abs <= INT32) return { kind: 'integer' };
    if (abs <= INT64) return { kind: 'bigint' };
    return { kind: 'decimal', digits: value.replace(/^[+-]/, '').length, scale: 0 };
  }
  const decimal = DECIMAL.exec(value);
  if (decimal) return { kind: 'decimal', digits: decimal[1]!.length, scale: decimal[2]!.length };
  if (/^(true|false)$/i.test(value)) return { kind: 'boolean' };
  const date = DATE.exec(value);
  if (date) return validDate(date[1]!, date[2]!, date[3]!) ? { kind: 'date' } : { kind: 'text' };
  const ts = TIMESTAMP.exec(value);
  if (ts) {
    const [, y, mo, d, h, mi, s, fraction, zone] = ts;
    const ok = validDate(y!, mo!, d!) && Number(h) < 24 && Number(mi) < 60 && Number(s ?? 0) < 60;
    if (!ok) return { kind: 'text' };
    return { kind: zone ? 'timestamptz' : 'timestamp', fraction: fraction?.length ?? 0 };
  }
  if (/^[[{]/.test(value)) {
    try {
      JSON.parse(value);
      return { kind: 'json' };
    } catch {
      return { kind: 'text' };
    }
  }
  return { kind: 'text' };
}

const NUMERIC: Kind[] = ['integer', 'bigint', 'decimal'];
const TEMPORAL: Kind[] = ['date', 'timestamp', 'timestamptz'];

/** The narrowest kind that holds both. */
function widen(a: Kind, b: Kind): Kind {
  if (a === b) return a;
  if (NUMERIC.includes(a) && NUMERIC.includes(b))
    return NUMERIC[Math.max(NUMERIC.indexOf(a), NUMERIC.indexOf(b))]!;
  if (TEMPORAL.includes(a) && TEMPORAL.includes(b))
    return TEMPORAL[Math.max(TEMPORAL.indexOf(a), TEMPORAL.indexOf(b), 1)]!;
  return 'text';
}

/** The column type for `values` (NULLs ignored) in `engine`'s names. */
export function inferColumnType(values: readonly (string | null)[], engine: EngineId): string {
  let kind: Kind | null = null;
  let digits = 0;
  let scale = 0;
  let fraction = 0;
  for (const value of values) {
    if (value === null || value === '') continue;
    const facts = factsOf(value);
    kind = kind === null ? facts.kind : widen(kind, facts.kind);
    if (facts.kind === 'decimal') {
      digits = Math.max(digits, facts.digits ?? 0);
      scale = Math.max(scale, facts.scale ?? 0);
    } else if (facts.kind === 'integer' || facts.kind === 'bigint') {
      digits = Math.max(digits, value.replace(/^[+-]/, '').length);
    }
    fraction = Math.max(fraction, facts.fraction ?? 0);
    if (kind === 'text') break;
  }
  if (kind === 'decimal') return decimalType(engine, digits, scale) ?? typeName('text', engine, fraction);
  return typeName(kind ?? 'text', engine, fraction);
}

/** An exact decimal type for `digits` before the point and `scale` after it, or null when `engine` has none. */
function decimalType(engine: EngineId, digits: number, scale: number): string | null {
  const precision = Math.max(digits + scale, 1);
  switch (engine) {
    case 'postgres':
      return 'numeric';
    case 'mysql':
    case 'mariadb':
      return precision <= 65 && scale <= 30 ? `decimal(${precision},${scale})` : null;
    case 'sqlite':
    case 'libsql':
      // NUMERIC keeps an integer within 64 bits and stores anything else as a REAL, exact to 15 digits.
      return precision <= 15 ? 'NUMERIC' : null;
    default:
      // A bare DECIMAL rounds: it is DECIMAL(18,0) on SQL Server and Redshift, and DECIMAL(18,3) on DuckDB.
      return precision <= 38 ? `DECIMAL(${precision},${scale})` : null;
  }
}

function typeName(kind: Exclude<Kind, 'decimal'>, engine: EngineId, fraction: number): string {
  switch (engine) {
    case 'postgres':
      return {
        integer: 'integer',
        bigint: 'bigint',
        boolean: 'boolean',
        date: 'date',
        timestamp: 'timestamp',
        timestamptz: 'timestamptz',
        json: 'jsonb',
        text: 'text',
      }[kind];
    case 'mysql':
    case 'mariadb':
      return {
        integer: 'int',
        bigint: 'bigint',
        boolean: 'tinyint(1)',
        date: 'date',
        timestamp: fraction > 0 ? `datetime(${fraction})` : 'datetime',
        timestamptz: fraction > 0 ? `datetime(${fraction})` : 'datetime',
        json: 'json',
        text: 'text',
      }[kind];
    case 'sqlite':
      return {
        integer: 'INTEGER',
        bigint: 'INTEGER',
        boolean: 'BOOLEAN',
        date: 'DATE',
        timestamp: 'DATETIME',
        timestamptz: 'DATETIME',
        json: 'JSON',
        text: 'TEXT',
      }[kind];
    default:
      return {
        integer: 'INTEGER',
        bigint: 'BIGINT',
        boolean: 'BOOLEAN',
        date: 'DATE',
        timestamp: 'TIMESTAMP',
        timestamptz: 'TIMESTAMP',
        json: 'TEXT',
        text: 'TEXT',
      }[kind];
  }
}
