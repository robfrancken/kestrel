import {
  suiteError,
  type CellValue,
  type EditValue,
  type ObjectRef,
  type RowChange,
  type TableStructure,
} from '@suite/contracts';

import { asMockEngine } from '../fixtures/engines';
import { structureOf, type MockRelation } from '../fixtures/servers';
import { compareCells } from './filters';
import type { MockState } from './state';

// Row identity and in-memory edits for table.* and edits.* (spec 01 §4.4).

/** The columns that identify a row: the primary key, else a unique constraint on non-null columns. */
export function keyOf(structure: TableStructure): string[] | null {
  if (structure.primaryKey?.length) return structure.primaryKey;
  const notNull = new Set(structure.columns.filter((c) => !c.nullable).map((c) => c.name));
  return structure.uniques.find((u) => u.columns.every((c) => notNull.has(c)))?.columns ?? null;
}

/** The relation, its structure and key, for edits; NOT_EDITABLE when rows can't be identified or stored. */
/** The engine edits rows later, as background mutations (WP 5.5, as the core's `rowEditsOff`). */
export const rowEditsOff = (mock: MockState, connectionId: string): boolean =>
  mock.ready(connectionId).info?.capabilities.rowEdits === false;

export function editable(
  mock: MockState,
  ref: ObjectRef,
): { relation: MockRelation; structure: TableStructure; key: string[]; rows: CellValue[][] } {
  if (rowEditsOff(mock, ref.connectionId))
    throw suiteError(
      'UNSUPPORTED',
      'This engine runs updates and deletes later, as background mutations, so the grid can’t edit rows',
      { hint: 'Change rows with ALTER TABLE … UPDATE or DELETE in a query.' },
    );
  const relation = mock.relation(ref);
  const structure = structureOf(mock.ready(ref.connectionId).server, relation);
  const key = keyOf(structure);
  const rows = relation.rows.stored();
  if (relation.kind !== 'table' || rows === null)
    throw suiteError('NOT_EDITABLE', `"${ref.name}" cannot be edited here`);
  if (!key)
    throw suiteError(
      'NOT_EDITABLE',
      `"${ref.name}" has no primary or unique key, so rows can't be identified`,
      {
        hint: 'Add a primary key to edit this table.',
      },
    );
  return { relation, structure, key, rows };
}

const sameKey = (row: CellValue[], at: number[], key: CellValue[]): boolean =>
  at.every((i, k) => {
    const want = key[k] ?? null;
    const have = row[i] ?? null;
    return want === null ? have === null : have !== null && compareCells(have, want) === 0;
  });

/** As the core refuses an update or a delete whose key matched no row (hunt 8 F2); `index` is the change's. */
const rowGone = (index: number) =>
  suiteError(
    'NOT_FOUND',
    'A row you changed is no longer in the table: it was deleted, or its key changed, since it was loaded. ' +
      'Nothing was saved.',
    {
      hint: 'Reload the rows to see them as they are now. Your changes are still there to save again.',
      data: { index },
    },
  );

/** Applies changes to a copy of the rows, so a failure leaves the table as it was (one transaction). */
export function applyChanges(
  structure: TableStructure,
  key: string[],
  rows: CellValue[][],
  changes: RowChange[],
  engine: string,
): {
  rows: CellValue[][];
  results: { index: number; rowsAffected: number; row: Record<string, CellValue> | null }[];
} {
  asMockEngine(engine);
  const columns = structure.columns;
  const indexOf = (name: string): number => {
    const i = columns.findIndex((c) => c.name === name);
    if (i < 0) throw suiteError('QUERY_ERROR', `column "${name}" does not exist`, { engineCode: '42703' });
    return i;
  };
  const keyAt = key.map(indexOf);
  const next = rows.map((row) => [...row]);
  const record = (row: CellValue[]): Record<string, CellValue> =>
    Object.fromEntries(columns.map((c, i) => [c.name, row[i] ?? null]));
  const resolve = (value: EditValue | undefined, i: number): CellValue => {
    const column = columns[i];
    if (value !== undefined && (value === null || typeof value !== 'object' || !('$default' in value)))
      return value;
    if (column?.autoIncrement)
      return Math.max(0, ...next.map((r) => (typeof r[i] === 'number' ? r[i] : 0))) + 1;
    return null;
  };
  const results = changes.map((change, index) => {
    switch (change.op) {
      case 'insert': {
        for (const name of Object.keys(change.values)) indexOf(name);
        const row = columns.map((c, i) => resolve(change.values[c.name], i));
        columns.forEach((c, i) => {
          if (!c.nullable && row[i] === null)
            throw suiteError('QUERY_ERROR', `null value in column "${c.name}" violates not-null constraint`, {
              engineCode: '23502',
            });
        });
        const id = keyAt.map((i) => row[i] ?? null);
        if (next.some((r) => sameKey(r, keyAt, id)))
          throw suiteError(
            'QUERY_ERROR',
            `duplicate key value violates unique constraint on (${key.join(', ')})`,
            { engineCode: '23505' },
          );
        next.push(row);
        return { index, rowsAffected: 1, row: record(row) };
      }
      case 'update': {
        const id = key.map((c) => change.key[c] ?? null);
        const hits = next.filter((r) => sameKey(r, keyAt, id));
        if (hits.length === 0) throw rowGone(index);
        for (const row of hits)
          for (const [name, value] of Object.entries(change.set))
            row[indexOf(name)] = resolve(value, indexOf(name));
        return { index, rowsAffected: hits.length, row: hits[0] ? record(hits[0]) : null };
      }
      case 'delete': {
        const id = key.map((c) => change.key[c] ?? null);
        const before = next.length;
        for (let r = next.length - 1; r >= 0; r--) if (sameKey(next[r] ?? [], keyAt, id)) next.splice(r, 1);
        if (next.length === before) throw rowGone(index);
        return { index, rowsAffected: before - next.length, row: null };
      }
    }
  });
  return { rows: next, results };
}
