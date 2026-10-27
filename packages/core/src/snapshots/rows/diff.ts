import { createReadStream } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';

import {
  CAPTURE_REDACTED,
  ROWS_DIFF_MAX_BYTES,
  ROWS_DIFF_ROWS_MAX,
  ROWS_DIFF_TABLES_MAX,
  RowsDiffSchema,
  suiteError,
  type CellValue,
  type RowsDiff,
  type RowsDiffTable,
  type SnapshotRow,
} from '@suite/contracts';

import { throwIfCancelled } from '#core/transfer/common';
import { readManifest, tableFile, type RowsManifestTable } from './manifest';
import { isSecretColumn } from './secret';
import { compareKeys, compareText, cutValue, sameValue } from './values';

// The step diff (capture and snapshot design §14, WP 13.19b): a merge of two rows snapshots' key-ordered files, table
// by table, in one pass each, holding only the rows it keeps. Per table, inserted, updated (each changed column's old
// and new value) and deleted rows by primary key; a keyless table by how many rows were added or removed. At most 50
// tables, 100 rows a table and 1 MB of JSON, values cut at 1 KiB; what was left out is counted. Secret columns read
// [redacted] wherever they show, keys included, though their changes are still found. A table either snapshot didn't
// read, whose key changed, or whose file isn't in key order (a collation the snapshot couldn't set aside) counts as
// left out: never shown wrong.

/** Room for the diff's own fields around its tables. */
const ENVELOPE_BYTES = 256;
/** Room for a table's own fields around its rows. */
const TABLE_BYTES = 128;

class Budget {
  constructor(public left: number) {}
  take(bytes: number): boolean {
    if (bytes > this.left) return false;
    this.left -= bytes;
    return true;
  }
  give(bytes: number): void {
    this.left += bytes;
  }
}

/** Thrown when a table's file breaks its key order. */
class OutOfOrder extends Error {}

interface Side {
  dir: string;
  table: RowsManifestTable;
}

interface Entry {
  key: CellValue[];
  row: CellValue[];
}

/** A table file's rows in turn, each checked to come after the one before. */
async function openTable(side: Side | undefined, key: readonly string[]) {
  if (side === undefined)
    return {
      columns: [] as string[],
      next: () => Promise.resolve(null as Entry | null),
      close: () => undefined,
    };
  const file = path.join(side.dir, tableFile(side.table.file ?? -1));
  const input = createReadStream(file, { encoding: 'utf8' });
  const lines = createInterface({ input, crlfDelay: Infinity });
  const iterator = lines[Symbol.asyncIterator]();
  const close = () => {
    lines.close();
    input.destroy();
  };
  const parse = (line: string): unknown => {
    try {
      return JSON.parse(line);
    } catch {
      throw new OutOfOrder();
    }
  };
  const header = await iterator.next().catch(() => {
    throw new OutOfOrder();
  });
  const columns = header.done ? null : parse(header.value);
  if (!Array.isArray(columns) || !columns.every((name) => typeof name === 'string')) {
    close();
    throw new OutOfOrder();
  }
  const at = key.map((name) => columns.indexOf(name));
  if (at.includes(-1)) {
    close();
    throw new OutOfOrder();
  }
  let previous: CellValue[] | null = null;
  return {
    columns,
    async next(): Promise<Entry | null> {
      const line = await iterator.next();
      if (line.done) return null;
      const row = parse(line.value);
      if (!Array.isArray(row)) throw new OutOfOrder();
      const keyOf = at.map((i) => (row[i] ?? null) as CellValue);
      if (previous !== null && compareKeys(previous, keyOf) >= 0) throw new OutOfOrder();
      previous = keyOf;
      return { key: keyOf, row: row as CellValue[] };
    },
    close,
  };
}

/** A table's diff, or `unchanged`, or `omitted` (not comparable); `bytes` is what its rows took of the budget. */
type Outcome =
  | { kind: 'unchanged' }
  | { kind: 'omitted'; bytes: number }
  | { kind: 'changed'; table: RowsDiffTable; bytes: number };

async function diffTable(
  name: string,
  from: Side | undefined,
  to: Side | undefined,
  budget: Budget,
  signal: AbortSignal,
): Promise<Outcome> {
  if (from?.table.read === false || to?.table.read === false) return { kind: 'omitted', bytes: 0 };
  if (from && to && JSON.stringify(from.table.key) !== JSON.stringify(to.table.key))
    return { kind: 'omitted', bytes: 0 };
  const key = (to ?? from)!.table.key;
  if (key === null) {
    const added = Math.abs((to?.table.rows ?? 0) - (from?.table.rows ?? 0));
    if (added === 0) return { kind: 'unchanged' };
    return {
      kind: 'changed',
      table: { name, inserted: [], updated: [], deleted: [], omitted: added, keyless: true },
      bytes: 0,
    };
  }

  const table: RowsDiffTable = { name, inserted: [], updated: [], deleted: [], omitted: 0, keyless: false };
  let bytes = 0;
  let changed = false;
  const secret = new Map<string, boolean>();
  const shown = (column: string, value: CellValue): CellValue => {
    let isSecret = secret.get(column);
    if (isSecret === undefined) secret.set(column, (isSecret = isSecretColumn(column)));
    return isSecret ? CAPTURE_REDACTED : cutValue(value);
  };
  // Object.fromEntries makes own properties, a column named __proto__ too.
  const rowOf = (columns: string[], row: CellValue[]): SnapshotRow =>
    Object.fromEntries(columns.map((column, i) => [column, shown(column, row[i] ?? null)]));
  const keep = <T>(list: T[], item: () => T): void => {
    changed = true;
    const count = table.inserted.length + table.updated.length + table.deleted.length;
    if (count < ROWS_DIFF_ROWS_MAX) {
      const value = item();
      const size = Buffer.byteLength(JSON.stringify(value)) + 1;
      if (budget.take(size)) {
        bytes += size;
        list.push(value);
        return;
      }
    }
    table.omitted += 1;
  };

  let left: Awaited<ReturnType<typeof openTable>> | null = null;
  let right: Awaited<ReturnType<typeof openTable>> | null = null;
  try {
    left = await openTable(from, key);
    right = await openTable(to, key);
    const [before, after] = [left, right];
    let x = await before.next();
    let y = await after.next();
    while (x !== null || y !== null) {
      throwIfCancelled(signal);
      const order = x === null ? 1 : y === null ? -1 : compareKeys(x.key, y.key);
      if (order < 0) {
        const gone = x!;
        keep(table.deleted, () => rowOf(before.columns, gone.row));
        x = await before.next();
      } else if (order > 0) {
        const added = y!;
        keep(table.inserted, () => rowOf(after.columns, added.row));
        y = await after.next();
      } else {
        const [old, now] = [x!, y!];
        const columns = [...new Set([...after.columns, ...before.columns])];
        const value = (side: typeof before, row: CellValue[], column: string): CellValue => {
          const i = side.columns.indexOf(column);
          return i === -1 ? null : (row[i] ?? null);
        };
        const changes = columns.flatMap((column) => {
          const [was, is] = [value(before, old.row, column), value(after, now.row, column)];
          return sameValue(was, is)
            ? []
            : [[column, { from: shown(column, was), to: shown(column, is) }] as const];
        });
        if (changes.length > 0)
          keep(table.updated, () => ({
            key: Object.fromEntries(key.map((column, i) => [column, shown(column, now.key[i] ?? null)])),
            changes: Object.fromEntries(changes),
          }));
        x = await before.next();
        y = await after.next();
      }
    }
  } catch (error) {
    if (!(error instanceof OutOfOrder)) throw error;
    return { kind: 'omitted', bytes };
  } finally {
    left?.close();
    right?.close();
  }
  return changed ? { kind: 'changed', table, bytes } : { kind: 'unchanged' };
}

/** How a diff names a table: with its schema, unless that is Postgres's `public` or the engine has none. */
const labelOf = (table: RowsManifestTable): string =>
  table.schema === null || table.schema === 'public' ? table.name : `${table.schema}.${table.name}`;

export async function diffRows(
  beforeDir: string,
  afterDir: string,
  options: { id: string; signal: AbortSignal },
): Promise<RowsDiff> {
  const [before, after] = await Promise.all([readManifest(beforeDir), readManifest(afterDir)]);
  const sides = (dir: string, tables: RowsManifestTable[]) =>
    new Map(tables.map((table) => [labelOf(table), { dir, table }]));
  const from = sides(beforeDir, before.tables);
  const to = sides(afterDir, after.tables);
  const names = [...new Set([...from.keys(), ...to.keys()])].sort(compareText);

  const budget = new Budget(ROWS_DIFF_MAX_BYTES - ENVELOPE_BYTES);
  const tables: RowsDiffTable[] = [];
  let omittedTables = Math.max(before.more, after.more);
  for (const name of names) {
    throwIfCancelled(options.signal);
    const header = TABLE_BYTES + Buffer.byteLength(JSON.stringify(name));
    // Past the table cap, a table is still compared, with no room, so a change in it is counted.
    const room = tables.length < ROWS_DIFF_TABLES_MAX && budget.take(header);
    const outcome = await diffTable(
      name,
      from.get(name),
      to.get(name),
      room ? budget : new Budget(0),
      options.signal,
    );
    if (outcome.kind !== 'changed' || !room) {
      if (room) budget.give(header + (outcome.kind === 'unchanged' ? 0 : outcome.bytes));
      if (outcome.kind !== 'unchanged') omittedTables += 1;
      continue;
    }
    tables.push(outcome.table);
  }

  const diff: RowsDiff = { id: options.id, tables, omittedTables };
  // The contract's own check, caps and size included: a diff that fails it is never handed out.
  if (!RowsDiffSchema.safeParse(diff).success)
    throw suiteError('INTERNAL', 'The step diff came out malformed');
  return diff;
}
