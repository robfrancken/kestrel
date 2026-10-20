import {
  DIFF_TTL_MINUTES,
  suiteError,
  type DiffItem,
  type DiffOptions,
  type SchemaDiff,
} from '@suite/contracts';

import { quoteIdentifier, type MockEngine } from '../fixtures/engines';
import type { MockState } from './state';

// diff.* (WP 4.1 for WP 5.12): any two schemas of one engine differ the same way, enough for the diff UI: a table and
// a column added, a foreign key and a view changed, an enum value dropped (Postgres), and a table removed with its
// foreign key. The mock compares no real objects and changes none when it applies a diff.

interface Change {
  item: Omit<DiffItem, 'sourceDdl' | 'targetDdl'> & { ddl: [string | null, string | null] };
  /** The statements, by phase: 0 drops foreign keys, 1 drops tables and views, 2 creates and alters, 3 adds keys. */
  statements: [phase: number, sql: string][];
  warning?: string;
}

function changes(engine: MockEngine): Change[] {
  const q = (name: string) => quoteIdentifier(engine, name);
  const fk = `ALTER TABLE ${q('orders')} ADD CONSTRAINT ${q('orders_customer_fk')} FOREIGN KEY (${q('customer_id')}) REFERENCES ${q('customers')} (${q('id')})`;
  const view = (total: string) =>
    `CREATE VIEW ${q('order_totals')} AS SELECT ${q('customer_id')}, ${total} FROM ${q('orders')}`;
  const list: Change[] = [
    {
      item: {
        id: 'i1',
        kind: 'table',
        change: 'added',
        name: 'audit_log',
        parentId: null,
        destructive: false,
        ddl: [
          `CREATE TABLE ${q('audit_log')} (${q('id')} bigint PRIMARY KEY, ${q('action')} text NOT NULL)`,
          null,
        ],
      },
      statements: [
        [2, `CREATE TABLE ${q('audit_log')} (${q('id')} bigint PRIMARY KEY, ${q('action')} text NOT NULL)`],
      ],
    },
    {
      item: {
        id: 'i2',
        kind: 'table',
        change: 'changed',
        name: 'orders',
        parentId: null,
        destructive: false,
        ddl: [null, null],
      },
      statements: [],
    },
    {
      item: {
        id: 'i3',
        kind: 'column',
        change: 'added',
        name: 'note',
        parentId: 'i2',
        destructive: false,
        ddl: [`${q('note')} text`, null],
      },
      statements: [[2, `ALTER TABLE ${q('orders')} ADD COLUMN ${q('note')} text`]],
    },
    {
      item: {
        id: 'i4',
        kind: 'foreignKey',
        change: 'changed',
        name: 'orders_customer_fk',
        parentId: 'i2',
        destructive: false,
        ddl: [`${fk} ON DELETE CASCADE`, fk],
      },
      statements: [
        [
          0,
          `ALTER TABLE ${q('orders')} DROP ${engine === 'postgres' ? 'CONSTRAINT' : 'FOREIGN KEY'} ${q('orders_customer_fk')}`,
        ],
        [3, `${fk} ON DELETE CASCADE`],
      ],
    },
    {
      item: {
        id: 'i5',
        kind: 'view',
        change: 'changed',
        name: 'order_totals',
        parentId: null,
        destructive: false,
        ddl: [view('sum(total) AS total'), view('count(*) AS total')],
      },
      statements: [
        [1, `DROP VIEW ${q('order_totals')}`],
        [2, view('sum(total) AS total')],
      ],
    },
    {
      item: {
        id: 'i6',
        kind: 'table',
        change: 'removed',
        name: 'legacy_orders',
        parentId: null,
        destructive: true,
        ddl: [null, `CREATE TABLE ${q('legacy_orders')} (${q('id')} bigint PRIMARY KEY)`],
      },
      statements: [[1, `DROP TABLE ${q('legacy_orders')}`]],
    },
    {
      item: {
        id: 'i7',
        kind: 'foreignKey',
        change: 'removed',
        name: 'legacy_orders_order_fk',
        parentId: 'i6',
        destructive: true,
        ddl: [null, 'FOREIGN KEY (order_id) REFERENCES orders (id)'],
      },
      statements: [
        [
          0,
          `ALTER TABLE ${q('legacy_orders')} DROP ${engine === 'postgres' ? 'CONSTRAINT' : 'FOREIGN KEY'} ${q('legacy_orders_order_fk')}`,
        ],
      ],
    },
  ];
  if (engine === 'postgres')
    list.push({
      item: {
        id: 'i8',
        kind: 'enum',
        change: 'changed',
        name: 'order_status',
        parentId: null,
        destructive: true,
        ddl: [
          "CREATE TYPE order_status AS ENUM ('new', 'paid')",
          "CREATE TYPE order_status AS ENUM ('new', 'paid', 'cancelled')",
        ],
      },
      statements: [
        [2, `ALTER TYPE ${q('order_status')} RENAME TO ${q('order_status_old')}`],
        [2, `CREATE TYPE ${q('order_status')} AS ENUM ('new', 'paid')`],
        [
          2,
          `ALTER TABLE ${q('orders')} ALTER COLUMN ${q('status')} TYPE ${q('order_status')} USING ${q('status')}::text::${q('order_status')}`,
        ],
        [2, `DROP TYPE ${q('order_status_old')}`],
      ],
      warning: "Rows whose status is 'cancelled' make the column change fail.",
    });
  return list;
}

interface Held {
  diff: SchemaDiff;
  engine: MockEngine;
  targetId: string;
  changes: Change[];
  expiresAt: number;
}

const held = new WeakMap<MockState, Map<string, Held>>();

export function compare(
  mock: MockState,
  engines: [MockEngine, MockEngine],
  targetId: string,
  options: DiffOptions,
): SchemaDiff {
  const [source, target] = engines;
  if (source !== target)
    throw suiteError('INVALID_INPUT', `A ${source} schema can't be compared with a ${target} one.`, {
      data: { reason: 'engineMismatch' },
    });
  const kinds = new Set(options.kinds);
  const list = changes(target).filter((change) => kinds.has(change.item.kind));
  const diff: SchemaDiff = {
    diffId: `diff_${mock.id()}`,
    engine: target,
    items: list.map(({ item: { ddl, ...item } }) => ({ ...item, sourceDdl: ddl[0], targetDdl: ddl[1] })),
    comparedAt: mock.iso(),
  };
  let byId = held.get(mock);
  if (!byId) held.set(mock, (byId = new Map<string, Held>()));
  byId.set(diff.diffId, {
    diff,
    engine: target,
    targetId,
    changes: list,
    expiresAt: mock.now().getTime() + DIFF_TTL_MINUTES * 60_000,
  });
  return diff;
}

/** A held diff; NOT_FOUND once it has expired. */
export function heldDiff(mock: MockState, diffId: string): Held {
  const found = held.get(mock)?.get(diffId);
  if (!found || found.expiresAt < mock.now().getTime())
    throw suiteError('NOT_FOUND', 'This comparison has expired', { hint: 'Compare the schemas again.' });
  return found;
}

/** The selected items' statements, foreign keys dropped first and added last. */
export function script(
  found: Held,
  selection: string[],
): { statements: string[]; warnings: string[]; destructiveItemIds: string[] } {
  const chosen = found.changes.filter((change) => selection.includes(change.item.id));
  const unknown = selection.filter((id) => !found.changes.some((change) => change.item.id === id));
  if (unknown.length > 0) throw suiteError('INVALID_INPUT', `No such diff item: ${unknown.join(', ')}`);
  const statements = chosen
    .flatMap((change) => change.statements)
    .map((entry, order) => ({ entry, order }))
    .sort((a, b) => a.entry[0] - b.entry[0] || a.order - b.order)
    .map(({ entry }) => entry[1]);
  return {
    statements,
    warnings: chosen.flatMap((change) => (change.warning === undefined ? [] : [change.warning])),
    destructiveItemIds: chosen.filter((change) => change.item.destructive).map((change) => change.item.id),
  };
}

/** The statements as a Laravel migration. */
export function laravelMigration(statements: string[]): string {
  const lines = statements.map(
    (sql) => `        DB::statement('${sql.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}');`,
  );
  return [
    '<?php',
    '',
    'use Illuminate\\Database\\Migrations\\Migration;',
    'use Illuminate\\Support\\Facades\\DB;',
    '',
    'return new class extends Migration',
    '{',
    '    public function up(): void',
    '    {',
    ...lines,
    '    }',
    '};',
    '',
  ].join('\n');
}
