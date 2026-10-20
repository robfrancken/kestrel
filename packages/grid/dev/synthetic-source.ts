import type { CellValue } from '@suite/contracts';
import { ref, shallowRef } from 'vue';

import type { GridColumn, RowSource } from '../src/types';

// The demo's RowSource (WP 1.9 item 12): 1,000,000 × 20 rows covering every CellKind and CellValue variant,
// generated on demand from (seed, row, column) so any row can be produced without storing the dataset. Rows land
// in a bounded cache after a simulated fetch latency, like the shell's LRU-backed source (02 §9.4).

export interface SyntheticSourceOptions {
  rows?: number;
  latencyMs?: number;
  seed?: number;
  /** Rows kept in the cache; the oldest are evicted first. */
  cacheRows?: number;
  /** Only the first this many columns: a table narrower than the window. */
  columns?: number;
}

export interface SyntheticSource extends RowSource {
  cachedRowCount(): number;
}

const STATUSES = ['pending', 'paid', 'shipped', 'cancelled'];

export const SYNTHETIC_COLUMNS: GridColumn[] = [
  {
    key: 'id',
    name: 'id',
    typeName: 'int8',
    kind: 'number',
    isPrimaryKey: true,
    pinned: true,
    nullable: false,
  },
  { key: 'name', name: 'name', typeName: 'varchar', kind: 'text', nullable: true },
  { key: 'email', name: 'email', typeName: 'text', kind: 'text', nullable: true },
  { key: 'active', name: 'active', typeName: 'bool', kind: 'boolean', nullable: true },
  { key: 'score', name: 'score', typeName: 'float8', kind: 'number', nullable: true },
  { key: 'big', name: 'big', typeName: 'numeric(30)', kind: 'bigint', nullable: true },
  { key: 'price', name: 'price', typeName: 'numeric(12,4)', kind: 'decimal', nullable: true },
  { key: 'born', name: 'born', typeName: 'date', kind: 'date', nullable: true },
  { key: 'alarm', name: 'alarm', typeName: 'time', kind: 'time', nullable: true },
  { key: 'created_at', name: 'created_at', typeName: 'timestamptz', kind: 'timestamp', nullable: false },
  { key: 'ttl', name: 'ttl', typeName: 'interval', kind: 'interval', nullable: true },
  { key: 'uuid', name: 'uuid', typeName: 'uuid', kind: 'uuid', nullable: false },
  {
    key: 'status',
    name: 'status',
    typeName: 'order_status',
    kind: 'enum',
    nullable: true,
    enumValues: STATUSES,
  },
  { key: 'payload', name: 'payload', typeName: 'jsonb', kind: 'json', nullable: true },
  { key: 'avatar', name: 'avatar', typeName: 'bytea', kind: 'binary', nullable: true },
  { key: 'tags', name: 'tags', typeName: 'int4[]', kind: 'array', nullable: true },
  { key: 'location', name: 'location', typeName: 'point', kind: 'other', nullable: true },
  {
    key: 'owner_id',
    name: 'owner_id',
    typeName: 'int4',
    kind: 'number',
    nullable: true,
    foreignKey: { schema: 'public', table: 'users', column: 'id' },
  },
  { key: 'notes', name: 'notes', typeName: 'text', kind: 'text', nullable: true },
  { key: 'document', name: 'document', typeName: 'text', kind: 'text', nullable: true },
];

const WORDS = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel', 'india', 'juliet'];
const LONG_TEXT = `${'The quick brown fox jumps over the lazy dog. '.repeat(12)}…and so on.`;

/** A 32-bit hash of (seed, row, column): cheap, stable and well enough spread for demo data. */
function hash(seed: number, row: number, column: number): number {
  let h =
    Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b) ^
    Math.imul(row + 1, 0xc2b2ae35) ^
    Math.imul(column + 7, 0x27d4eb2f);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  return (h ^ (h >>> 15)) >>> 0;
}

const pad = (value: number, width = 2): string => String(value).padStart(width, '0');

function hex(h: number, bytes: number): string {
  let out = '';
  let x = h;
  for (let i = 0; i < bytes; i++) {
    x = Math.imul(x ^ (x >>> 13), 0x5bd1e995) >>> 0;
    out += (x & 0xff).toString(16).padStart(2, '0');
  }
  return out;
}

function value(columnIndex: number, row: number, h: number): CellValue {
  // Nullable columns are NULL for about one row in twelve.
  if (SYNTHETIC_COLUMNS[columnIndex]?.nullable && h % 12 === 0) return null;
  switch (columnIndex) {
    case 0:
      return row + 1;
    case 1:
      return h % 9 === 1 ? '' : `${WORDS[h % 10]} ${WORDS[(h >>> 4) % 10]}`;
    case 2:
      return `${WORDS[h % 10]}.${row}@example.com`;
    case 3:
      return h % 2 === 0;
    case 4:
      return ((h % 2_000_000) - 1_000_000) / 1000;
    case 5:
      return { $t: 'bigint', v: `${9_007_199_254_740_993n + BigInt(h)}` };
    case 6:
      return { $t: 'decimal', v: `${h % 100_000}.${pad(h % 10_000, 4)}` };
    case 7:
      return { $t: 'date', v: `${1950 + (h % 70)}-${pad(1 + (h % 12))}-${pad(1 + (h % 28))}` };
    case 8:
      return {
        $t: 'time',
        v: `${pad(h % 24)}:${pad(h % 60)}:${pad((h >>> 6) % 60)}.${pad(h % 1_000_000, 6)}`,
      };
    case 9:
      return {
        $t: 'timestamp',
        v: `2026-${pad(1 + (h % 12))}-${pad(1 + (h % 28))} ${pad(h % 24)}:${pad((h >>> 3) % 60)}:00+00`,
        tz: true,
      };
    case 10:
      return { $t: 'interval', v: `${h % 30} days ${pad(h % 24)}:${pad(h % 60)}:00` };
    case 11:
      return `${hex(h, 4)}-${hex(h + 1, 2)}-4${hex(h + 2, 2).slice(1)}-a${hex(h + 3, 2).slice(1)}-${hex(h + 4, 6)}`;
    case 12:
      return STATUSES[h % 4] ?? null;
    case 13:
      return {
        $t: 'json',
        v: JSON.stringify({ id: row, tags: [WORDS[h % 10]], nested: { ok: h % 2 === 0 } }),
      };
    case 14: {
      const size = 16 + (h % 50_000);
      return { $t: 'binary', size, hex: hex(h, Math.min(size, 64)) };
    }
    case 15:
      return h % 5 === 0
        ? {
            $t: 'array',
            v: [
              { $t: 'array', v: [1, 2] },
              { $t: 'array', v: [h % 10, null] },
            ],
          }
        : { $t: 'array', v: [h % 10, (h >>> 4) % 10, (h >>> 8) % 10] };
    case 16:
      return { $t: 'other', v: `(${h % 180},${(h >>> 8) % 90})`, typeName: 'point' };
    case 17:
      return 1 + (h % 10_000);
    case 18:
      return h % 3 === 0 ? LONG_TEXT : `${WORDS[(h >>> 2) % 10]}`;
    default:
      return h % 4 === 0
        ? { $t: 'large', kind: 'text', size: 300_000 + (h % 1_000_000), preview: LONG_TEXT.slice(0, 80) }
        : `doc ${row}`;
  }
}

function makeRow(seed: number, row: number): CellValue[] {
  const cells: CellValue[] = new Array<CellValue>(SYNTHETIC_COLUMNS.length);
  for (let column = 0; column < SYNTHETIC_COLUMNS.length; column++)
    cells[column] = value(column, row, hash(seed, row, column));
  return cells;
}

export function createSyntheticSource(options: SyntheticSourceOptions = {}): SyntheticSource {
  const { rows = 1_000_000, latencyMs = 30, seed = 1, cacheRows = 20_000 } = options;
  // Row data stays out of Vue's reactivity (03 §12): a plain Map, with `version` as the only signal.
  const cache = new Map<number, readonly CellValue[]>();
  const columns = shallowRef(SYNTHETIC_COLUMNS.slice(0, options.columns));
  const rowCount = ref(rows);
  const complete = ref(true);
  const version = ref(0);

  async function ensureRange(start: number, end: number): Promise<void> {
    const from = Math.max(0, Math.floor(start));
    const to = Math.min(rows, Math.ceil(end));
    let missing = false;
    for (let row = from; row < to && !missing; row++) missing = !cache.has(row);
    if (!missing) return;
    if (latencyMs > 0) await new Promise((resolve) => setTimeout(resolve, latencyMs));
    for (let row = from; row < to; row++) {
      // Rows already cached are re-inserted, not regenerated, to refresh their place in the eviction order.
      const cached = cache.get(row);
      if (cached) cache.delete(row);
      cache.set(row, cached ?? Object.freeze(makeRow(seed, row)));
    }
    while (cache.size > cacheRows) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
    version.value++;
  }

  return {
    columns,
    rowCount,
    complete,
    version,
    getRow: (index) => cache.get(index),
    ensureRange,
    cachedRowCount: () => cache.size,
  };
}
