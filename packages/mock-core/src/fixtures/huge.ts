import type { CellValue } from '@freetable/contracts';

import { emptySchema, lazyRows, type MockServer } from './servers';
import type { ShopColumn, ShopTable } from './shop';
import { seq } from './values';

// The `huge` scenario (spec 03 §13): 10,000 tables in a `bulk` schema, and `big_events`, a 1,000,000 × 20 table
// whose rows are computed from their index, deterministically, and never stored.

export const HUGE_TABLES = 10_000;
export const BIG_EVENTS_ROWS = 1_000_000;

const bulkColumns: ShopColumn[] = [
  { name: 'id', kind: 'number', type: 'integer', nullable: false, gen: seq },
  { name: 'name', kind: 'text', type: 'varchar(100)', gen: (row) => `item ${row + 1}` },
  {
    name: 'amount',
    kind: 'decimal',
    type: 'numeric(10,2)',
    gen: (row) => ({ $t: 'decimal', v: (row * 1.5).toFixed(2) }),
  },
];

const KINDS: [ShopColumn['kind'], string][] = [
  ['number', 'integer'],
  ['text', 'text'],
  ['decimal', 'numeric(12,2)'],
  ['timestamp', 'timestamptz'],
  ['boolean', 'boolean'],
];

const eventColumns: ShopColumn[] = [
  {
    name: 'id',
    kind: 'bigint',
    type: 'bigint',
    nullable: false,
    gen: (row) => ({ $t: 'bigint', v: String(row + 1) }),
  },
  ...Array.from({ length: 19 }, (_, i): ShopColumn => {
    const [kind, type] = KINDS[i % KINDS.length] ?? ['text', 'text'];
    return { name: `c${String(i + 1).padStart(2, '0')}_${kind}`, kind, type, gen: () => null };
  }),
];

/** Row `i` of big_events. */
function eventRow(i: number): CellValue[] {
  return [
    { $t: 'bigint', v: String(i + 1) },
    ...Array.from({ length: 19 }, (_, c): CellValue => {
      const n = (i * 31 + c * 17) % 100_000;
      switch (KINDS[c % KINDS.length]?.[0]) {
        case 'number':
          return n;
        case 'decimal':
          return { $t: 'decimal', v: (n / 100).toFixed(2) };
        case 'timestamp':
          return { $t: 'timestamp', v: `2026-0${(n % 9) + 1}-1${n % 10} 12:00:00+00`, tz: true };
        case 'boolean':
          return n % 2 === 0;
        default:
          return `event ${i + 1}.${c + 1}`;
      }
    }),
  ];
}

/** Adds the huge objects to a Postgres server's `shop` database. */
export function addHugeObjects(server: MockServer): void {
  const shop = server.databases.get('shop');
  const publicSchema = shop?.schemas.get('public');
  if (!shop || !publicSchema) return;
  const bulk = emptySchema('bulk');
  for (let i = 1; i <= HUGE_TABLES; i++) {
    const name = `table_${String(i).padStart(5, '0')}`;
    const table: ShopTable = { name, schema: 'public', rows: 5, columns: bulkColumns, primaryKey: ['id'] };
    bulk.relations.set(name, {
      kind: 'table',
      database: 'shop',
      schema: 'bulk',
      name,
      table,
      definition: null,
      rows: lazyRows(5, (row) => bulkColumns.map((c) => c.gen(row, () => 0))),
    });
  }
  shop.schemas.set('bulk', bulk);
  const bigEvents: ShopTable = {
    name: 'big_events',
    schema: 'public',
    comment: '1,000,000 generated rows (huge scenario)',
    rows: BIG_EVENTS_ROWS,
    columns: eventColumns,
    primaryKey: ['id'],
  };
  publicSchema.relations.set('big_events', {
    kind: 'table',
    database: 'shop',
    schema: 'public',
    name: 'big_events',
    table: bigEvents,
    definition: null,
    rows: lazyRows(BIG_EVENTS_ROWS, eventRow),
  });
}
