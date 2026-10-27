import { createHash, createHmac, randomBytes } from 'node:crypto';

import type { CellValue } from '@suite/contracts';

// Values in rows snapshots and their diff (capture and snapshot design §10.3 and §14, WP 13.19b).
//
// The key order: a rows snapshot's SELECT orders each table by its key in byte order (numbers by value, everything
// else by its text in code points, see catalog.ts), and compareKeys is that order, so the diff merges two files in
// one pass. A file that turns out not to follow it is left out of the diff, never shown wrong (diff.ts).
//
// The 1 KiB cut: a value past it is kept as a `large` value, its size and first KiB, so neither a snapshot nor its
// diff holds a whole document. The snapshot's copy also keeps a digest of the whole value (`sha`, never shown), so a
// change past the first KiB is still a change.

export const VALUE_MAX_BYTES = 1024;

type Large = Extract<CellValue, { $t: 'large' }>;
/** A large value as a snapshot stores it: with the whole value's digest. */
type StoredLarge = Large & { sha?: string };

/** Null, booleans, numbers, text, binary, then anything else: SQLite's order of types, which the others never mix. */
function rank(value: CellValue): number {
  if (value === null) return 0;
  switch (typeof value) {
    case 'boolean':
      return 1;
    case 'number':
      return 2;
    case 'string':
      return 3;
  }
  switch (value.$t) {
    case 'bigint':
    case 'decimal':
      return 2;
    case 'binary':
    case 'bytes':
      return 4;
    case 'array':
    case 'large':
      return 5;
    default:
      return 3;
  }
}

/** Code point order, which is UTF-8's byte order: UTF-16 units put astral code points before U+E000–U+FFFF. */
export function compareText(a: string, b: string): number {
  if (a === b) return 0;
  const shared = Math.min(a.length, b.length);
  for (let i = 0; i < shared; i++) {
    let x = a.charCodeAt(i);
    let y = b.charCodeAt(i);
    if (x === y) continue;
    // Surrogates up past U+E000–U+FFFF, which come down by the same span.
    x = x >= 0xd800 && x <= 0xdfff ? x + 0x2000 : x >= 0xe000 ? x - 0x800 : x;
    y = y >= 0xd800 && y <= 0xdfff ? y + 0x2000 : y >= 0xe000 ? y - 0x800 : y;
    return x - y;
  }
  return a.length - b.length;
}

/** A decimal's sign, integer digits and fraction digits, without leading or trailing zeros. */
function decimalParts(text: string): { negative: boolean; whole: string; fraction: string } {
  const negative = text.startsWith('-');
  const [whole = '', fraction = ''] = text.replace(/^[-+]/, '').split('.');
  const parts = { whole: whole.replace(/^0+/, ''), fraction: fraction.replace(/0+$/, '') };
  return { negative: negative && (parts.whole !== '' || parts.fraction !== ''), ...parts };
}

/** Two decimals by value, as text, so integers past 2^53 compare exactly. */
function compareDecimal(a: string, b: string): number {
  const x = decimalParts(a);
  const y = decimalParts(b);
  if (x.negative !== y.negative) return x.negative ? -1 : 1;
  const width = Math.max(x.fraction.length, y.fraction.length);
  const magnitude =
    x.whole.length - y.whole.length ||
    compareText(x.whole, y.whole) ||
    compareText(x.fraction.padEnd(width, '0'), y.fraction.padEnd(width, '0'));
  return x.negative ? -magnitude : magnitude;
}

const numeric = (value: CellValue): string =>
  typeof value === 'number' ? String(value) : (value as { v: string }).v;

const textOf = (value: CellValue): string =>
  typeof value === 'string' ? value : ((value as { v?: string }).v ?? JSON.stringify(value));

function compareCell(a: CellValue, b: CellValue): number {
  const order = rank(a) - rank(b);
  if (order !== 0) return order;
  switch (rank(a)) {
    case 0:
      return 0;
    case 1:
      return Number(a) - Number(b);
    case 2: {
      if (typeof a === 'number' && typeof b === 'number') return a - b;
      const [x, y] = [numeric(a), numeric(b)];
      // A float written with an exponent compares as a float.
      return /e/i.test(x + y) ? Number(x) - Number(y) : compareDecimal(x, y);
    }
    case 4: {
      const [x, y] = [a, b].map((value) => {
        const tagged = value as { hex?: string; base64?: string };
        return tagged.hex ?? Buffer.from(tagged.base64 ?? '', 'base64').toString('hex');
      });
      return compareText(x!, y!);
    }
    case 5:
      return compareText(JSON.stringify(a), JSON.stringify(b));
    default:
      return compareText(textOf(a), textOf(b));
  }
}

/** Two keys, column by column, in the order a rows snapshot's SELECT reads them. */
export function compareKeys(a: readonly CellValue[], b: readonly CellValue[]): number {
  const shared = Math.min(a.length, b.length);
  for (let i = 0; i < shared; i++) {
    const order = compareCell(a[i] ?? null, b[i] ?? null);
    if (order !== 0) return order;
  }
  return a.length - b.length;
}

/** The longest start of `text` within `max` UTF-8 bytes, never half a character. */
function startOf(text: string, max: number): string {
  let bytes = 0;
  let end = 0;
  for (const char of text) {
    const size = Buffer.byteLength(char);
    if (bytes + size > max) break;
    bytes += size;
    end += char.length;
  }
  return text.slice(0, end);
}

/** The text a value is measured and cut by, and the large value's kind; null for a value never cut. */
function cuttable(value: CellValue): { text: string; kind: Large['kind']; size?: number } | null {
  if (typeof value === 'string') return { text: value, kind: 'text' };
  if (value === null || typeof value !== 'object') return null;
  switch (value.$t) {
    case 'large':
    case 'binary': // already the first 64 bytes
    case 'bigint':
    case 'decimal':
      return null;
    case 'json':
      return { text: value.v, kind: 'json' };
    case 'bytes':
      return { text: value.base64, kind: 'binary', size: Buffer.from(value.base64, 'base64').length };
    case 'array':
      return { text: JSON.stringify(value.v), kind: 'text' };
    default:
      return { text: value.v, kind: 'text' };
  }
}

/** The value as a snapshot keeps it: past 1 KiB, a large value with the whole value's digest. */
export function storedValue(value: CellValue): CellValue {
  const cut = cuttable(value);
  // A UTF-16 unit is at most 3 UTF-8 bytes, so most values need no count.
  if (cut === null || cut.text.length * 3 <= VALUE_MAX_BYTES) return value;
  const bytes = Buffer.byteLength(cut.text);
  if (bytes <= VALUE_MAX_BYTES) return value;
  const large: StoredLarge = {
    $t: 'large',
    kind: cut.kind,
    size: cut.size ?? bytes,
    preview: startOf(cut.text, VALUE_MAX_BYTES),
    sha: createHash('sha256').update(cut.text).digest('hex').slice(0, 32),
  };
  return large;
}

/** The value as a diff shows it: cut at 1 KiB, never with a snapshot's digest. */
export function cutValue(value: CellValue): CellValue {
  const stored = storedValue(value);
  if (stored === null || typeof stored !== 'object' || stored.$t !== 'large') return stored;
  return { $t: 'large', kind: stored.kind, size: stored.size, preview: stored.preview };
}

/** The key of this core run's secret digests (the review of #374): in memory only, new at every start. */
const RUN_KEY = randomBytes(32);

/**
 * A secret value as a snapshot keeps it: an HMAC with this run's key alone, which tells a change and nothing else, and
 * which no one can redo from a guess. Two snapshots compare only within one run: across a restart, every secret
 * value would read as changed, and a step's two snapshots are taken in one.
 */
export const digestOf = (value: CellValue): CellValue =>
  value === null ? null : `hmac:${createHmac('sha256', RUN_KEY).update(JSON.stringify(value)).digest('hex')}`;

/** A count as the driver gives it: a number, its text, or a big integer. */
export const countOf = (cell: unknown): number =>
  Number(typeof cell === 'object' && cell !== null && 'v' in cell ? (cell as { v: string }).v : cell);

/** Whether two stored values are the same value. */
export const sameValue = (a: CellValue, b: CellValue): boolean => JSON.stringify(a) === JSON.stringify(b);
