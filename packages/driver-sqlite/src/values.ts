import type { CellKind, CellValue } from '@suite/contracts';

// SQLite values → CellValue (spec 02 §2.5 and §7.3, WP 1.3 item 3). Runs in the worker, so it imports only types.
// Integers arrive as BigInt (`safeIntegers(true)`); BLOBs keep every byte as `bytes`, which the core's result store
// shows as a `binary` preview.

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);
const ZONE = /(?:[zZ]|[+-]\d\d(?::?\d\d)?)$/;

function integer(value: bigint, kind: CellKind): CellValue {
  if (kind === 'boolean' && (value === 0n || value === 1n)) return value === 1n;
  if (value <= MAX_SAFE && value >= -MAX_SAFE) return Number(value);
  return { $t: 'bigint', v: value.toString() };
}

function text(value: string, kind: CellKind): CellValue {
  switch (kind) {
    case 'date':
      return { $t: 'date', v: value };
    case 'time':
      return { $t: 'time', v: value };
    case 'timestamp':
      return { $t: 'timestamp', v: value, tz: ZONE.test(value) };
    case 'json':
      return { $t: 'json', v: value };
    default:
      return value;
  }
}

/** One value as a CellValue, given its column's kind. */
export function cellValue(value: unknown, kind: CellKind): CellValue {
  if (value === null || value === undefined) return null;
  if (typeof value === 'bigint') return integer(value, kind);
  if (typeof value === 'number') {
    if (Number.isFinite(value)) return value;
    return { $t: 'other', v: value > 0 ? 'Infinity' : '-Infinity', typeName: 'REAL' };
  }
  if (typeof value === 'string') return text(value, kind);
  if (value instanceof Uint8Array)
    return {
      $t: 'bytes',
      base64: Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('base64'),
    };
  // SQLite returns only the types above; anything else is a library change worth seeing, not hiding.
  return { $t: 'other', v: JSON.stringify(value) ?? '', typeName: '' };
}

export function mapRow(row: unknown[], kinds: CellKind[]): CellValue[] {
  return row.map((value, i) => cellValue(value, kinds[i] ?? 'other'));
}
