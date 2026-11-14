import {
  DIFF_HELD_MAX,
  DIFF_ITEMS_MAX,
  DIFF_TTL_MINUTES,
  suiteError,
  type DiffItem,
  type DiffOptions,
  type SchemaDiff,
} from '@suite/contracts';

import { CONNECTION_IDS } from '../fixtures/connections';
import { quoteIdentifier, type MockEngine } from '../fixtures/engines';
import type { MockState } from './state';

// diff.* (WP 4.1 for WP 5.12): any two schemas of one engine differ the same way, enough for the diff UI: a table and
// a column added, a foreign key and a view changed, an enum value dropped (Postgres), a table removed with its foreign
// key, a column comment and a routine's whitespace changed (hidden by their ignore options). The user's table renames
// pair an added and a removed table; the huge scenario adds 2,000 items for the virtualised tree; staging-shop's apply
// always finds its target changed. The mock compares no real objects and changes none when it applies a diff.

interface Change {
  item: Omit<DiffItem, 'sourceDdl' | 'targetDdl'> & { ddl: [string | null, string | null] };
  /** The option that hides it: the change is only in a comment, or only in whitespace. */
  hiddenBy?: 'ignoreComments' | 'ignoreWhitespace';
  /** The statements, by phase: 0 drops foreign keys, 1 drops tables and views, 2 creates and alters, 3 adds keys. */
  statements: [phase: number, sql: string][];
  warning?: string;
  /** Its statements lose data (safety reason `dataLoss`). */
  dataLoss?: boolean;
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
      dataLoss: true,
    });
  const comment = (text: string) =>
    engine === 'postgres'
      ? `COMMENT ON COLUMN ${q('orders')}.${q('total')} IS '${text}'`
      : `ALTER TABLE ${q('orders')} MODIFY COLUMN ${q('total')} decimal(10,2) COMMENT '${text}'`;
  const routine = (body: string) =>
    `CREATE FUNCTION order_total(integer) RETURNS numeric AS $$${body}$$ LANGUAGE sql`;
  list.push(
    {
      item: {
        id: 'i9',
        kind: 'column',
        change: 'changed',
        name: 'total',
        parentId: 'i2',
        destructive: false,
        ddl: [comment('Gross total'), comment('Total')],
      },
      statements: [[2, comment('Gross total')]],
      hiddenBy: 'ignoreComments',
    },
    {
      item: {
        id: 'i10',
        kind: 'routine',
        change: 'changed',
        name: 'order_total(integer)',
        parentId: null,
        destructive: false,
        ddl: [
          routine('\n  SELECT sum(total) FROM orders WHERE customer_id = $1\n'),
          routine(' SELECT sum(total) FROM orders WHERE customer_id = $1 '),
        ],
      },
      statements: [
        [1, 'DROP FUNCTION order_total(integer)'],
        [2, routine('\n  SELECT sum(total) FROM orders WHERE customer_id = $1\n')],
      ],
      hiddenBy: 'ignoreWhitespace',
    },
  );
  return list;
}

/** The huge scenario's 2,000 more items: 400 changed tables with four added columns each. */
function hugeChanges(engine: MockEngine): Change[] {
  const q = (name: string) => quoteIdentifier(engine, name);
  return Array.from({ length: 400 }, (_, t): Change[] => {
    const table = `events_${String(t).padStart(4, '0')}`;
    const parent: Change = {
      item: {
        id: `h${t}`,
        kind: 'table',
        change: 'changed',
        name: table,
        parentId: null,
        destructive: false,
        ddl: [null, null],
      },
      statements: [],
    };
    const columns = [1, 2, 3, 4].map((c): Change => ({
      item: {
        id: `h${t}c${c}`,
        kind: 'column',
        change: 'added',
        name: `extra_${c}`,
        parentId: `h${t}`,
        destructive: false,
        ddl: [`${q(`extra_${c}`)} text`, null],
      },
      statements: [[2, `ALTER TABLE ${q(table)} ADD COLUMN ${q(`extra_${c}`)} text`]],
    }));
    return [parent, ...columns];
  }).flat();
}

/**
 * The user's table renames: an added table and a removed one they matched become one changed item, whose script
 * renames the removed table; the removed table's own items go.
 */
function paired(engine: MockEngine, list: Change[], options: DiffOptions): Change[] {
  const q = (name: string) => quoteIdentifier(engine, name);
  let out = list;
  for (const rename of options.renames.filter((r) => r.kind === 'table')) {
    const added = out.find(
      (c) => c.item.kind === 'table' && c.item.change === 'added' && c.item.name === rename.source,
    );
    const removed = out.find(
      (c) => c.item.kind === 'table' && c.item.change === 'removed' && c.item.name === rename.target,
    );
    if (!added || !removed) continue;
    const merged: Change = {
      item: { ...added.item, change: 'changed', ddl: [added.item.ddl[0], removed.item.ddl[1]] },
      statements: [[2, `ALTER TABLE ${q(rename.target)} RENAME TO ${q(rename.source)}`]],
    };
    out = out.flatMap((c) =>
      c === added ? [merged] : c === removed || c.item.parentId === removed.item.id ? [] : [c],
    );
  }
  return out;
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
  // MySQL and MariaDB are one family: either compares with the other, and the diff takes the target's engine.
  const family = (engine: MockEngine): MockEngine => (engine === 'mariadb' ? 'mysql' : engine);
  if (family(source) !== family(target))
    throw suiteError('INVALID_INPUT', `A ${source} schema can't be compared with a ${target} one.`, {
      data: { reason: 'engineMismatch' },
    });
  const kinds = new Set(options.kinds);
  const all = [...changes(target), ...(mock.scenario.huge ? hugeChanges(target) : [])];
  const list = paired(target, all, options).filter(
    (change) => kinds.has(change.item.kind) && (change.hiddenBy === undefined || !options[change.hiddenBy]),
  );
  if (list.length > DIFF_ITEMS_MAX)
    throw suiteError('INVALID_INPUT', 'These schemas differ in too many objects to compare at once.', {
      hint: 'Compare fewer object kinds, or one schema at a time.',
      data: { reason: 'diffTooLarge' },
    });
  const diff: SchemaDiff = {
    // Random, as the core's: a diff id can't be guessed from another.
    diffId: crypto.randomUUID(),
    engine: target,
    items: list.map(({ item: { ddl, ...item } }) => ({ ...item, sourceDdl: ddl[0], targetDdl: ddl[1] })),
    comparedAt: mock.iso(),
    ...(target === 'postgres' ? { warnings: ['Domains and composite types are not compared.'] } : {}),
  };
  let byId = held.get(mock);
  if (!byId) held.set(mock, (byId = new Map<string, Held>()));
  // At most DIFF_HELD_MAX per target connection: the oldest goes (a Map keeps insertion order).
  const forTarget = [...byId.values()].filter((h) => h.targetId === targetId);
  for (const old of forTarget.slice(0, Math.max(0, forTarget.length - DIFF_HELD_MAX + 1)))
    byId.delete(old.diff.diffId);
  byId.set(diff.diffId, {
    diff,
    engine: target,
    targetId,
    changes: list,
    expiresAt: mock.now().getTime() + DIFF_TTL_MINUTES * 60_000,
  });
  return diff;
}

/** A held diff; NOT_FOUND with reason diffExpired once it has expired or been dropped. */
export function heldDiff(mock: MockState, diffId: string): Held {
  const found = held.get(mock)?.get(diffId);
  if (!found || found.expiresAt < mock.now().getTime())
    throw suiteError('NOT_FOUND', 'This comparison has expired', {
      hint: 'Compare the schemas again.',
      data: { reason: 'diffExpired' },
    });
  return found;
}

/**
 * The core's check that the target hasn't changed since the compare. staging-shop's always has, so the Schema diff
 * tab's banner can be tested.
 */
export function checkTarget(found: Held): void {
  if (found.targetId === CONNECTION_IDS.stagingShop)
    throw suiteError('INVALID_INPUT', 'The target has changed since the schemas were compared.', {
      hint: 'Compare the schemas again.',
      data: { reason: 'targetChanged' },
    });
}

/** The selected items' statements, foreign keys dropped first and added last. */
export function script(
  found: Held,
  selection: string[],
): { statements: string[]; warnings: string[]; destructiveItemIds: string[]; transactional: boolean } {
  const chosen = found.changes.filter((change) => selection.includes(change.item.id));
  const unknown = selection.filter((id) => !found.changes.some((change) => change.item.id === id));
  if (unknown.length > 0)
    throw suiteError('INVALID_INPUT', `No such diff item: ${unknown.join(', ')}`, {
      data: { reason: 'unknownDiffItem' },
    });
  const statements = chosen
    .flatMap((change) => change.statements)
    .map((entry, order) => ({ entry, order }))
    .sort((a, b) => a.entry[0] - b.entry[0] || a.order - b.order)
    .map(({ entry }) => entry[1]);
  return {
    statements,
    warnings: chosen.flatMap((change) => (change.warning === undefined ? [] : [change.warning])),
    destructiveItemIds: chosen.filter((change) => change.item.destructive).map((change) => change.item.id),
    // Postgres and SQLite run DDL in a transaction; MySQL and MariaDB commit each statement.
    transactional: found.engine === 'postgres' || found.engine === 'sqlite',
  };
}

/** The statements that lose data, of those a selection runs. */
export function lossyStatements(found: Held, selection: string[]): Set<string> {
  return new Set(
    found.changes
      .filter((change) => change.dataLoss === true && selection.includes(change.item.id))
      .flatMap((change) => change.statements.map(([, sql]) => sql)),
  );
}

/** `SQL`, or `SQL_1`, `SQL_2`… when a line of the statement would close the nowdoc, as the core picks it. */
function terminator(sql: string): string {
  const lines = sql.split(/\r\n|\r|\n/).map((line) => line.replace(/^[ \t]+/, ''));
  for (let n = 0; ; n++) {
    const word = n === 0 ? 'SQL' : `SQL_${n}`;
    if (!lines.some((line) => line.startsWith(word) && !/^[A-Za-z0-9_]/.test(line.slice(word.length))))
      return word;
  }
}

/**
 * The statements as an anonymous Laravel migration, as the core writes it: `up()` runs each with DB::unprepared in a
 * nowdoc, `down()` is empty.
 */
export function laravelMigration(statements: string[]): string {
  const lines = statements.map((sql) => {
    const end = terminator(sql);
    return `        DB::unprepared(<<<'${end}'\n${sql}\n${end});`;
  });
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
    '',
    '    public function down(): void',
    '    {',
    '        // A schema diff only goes forward.',
    '    }',
    '};',
    '',
  ].join('\n');
}
