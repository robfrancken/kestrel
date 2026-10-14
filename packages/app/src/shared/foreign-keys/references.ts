import type { CellValue, FilterGroup, ObjectRef, TableStructure } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';

import type { RowReference } from '../../shell/types';
import { condition, eqAll, group } from './filters';
import { relatedRef } from './related-ref';

// Rows that reference a row (database 1.x §3.1, §3.4, DATA-13): the foreign keys that point at a table, resolved to
// the columns on both sides, and the filters that open each referencing table on the rows that point at the
// selected ones. Counts run only when asked (E4).

/** Rows Referenced by filters on at most; a bigger selection is refused. */
export const REFERENCE_ROW_LIMIT = 1_000;
/** Items in the grid's Referenced by menu; the rest are in Structure. */
export const REFERENCE_MENU_LIMIT = 50;

export interface ResolvedReference {
  table: ObjectRef;
  constraint: string;
  /** The referencing table's columns. */
  columns: string[];
  /** This table's columns they point at, same order. */
  referencedColumns: string[];
}

/**
 * Each `referencedBy` entry, resolved through the referencing table's own structure (`loadStructure` is
 * schema.table, cached by the core) and its foreign key with the same constraint name: `referencedBy` doesn't name
 * the columns it points at. An SQLite key declared without columns points at this table's primary key. Entries
 * that fail to resolve are left out.
 */
export async function resolveReferences(input: {
  from: ObjectRef;
  structure: TableStructure;
  schemas: boolean;
  loadStructure(ref: ObjectRef): Promise<TableStructure>;
}): Promise<ResolvedReference[]> {
  const { from, structure, schemas } = input;
  const loads = new Map<string, Promise<TableStructure | null>>();
  const load = (ref: ObjectRef): Promise<TableStructure | null> => {
    const id = JSON.stringify([ref.database, ref.schema, ref.name]);
    let found = loads.get(id);
    if (!found) {
      found = input.loadStructure(ref).catch(() => null);
      loads.set(id, found);
    }
    return found;
  };
  const resolved = await Promise.all(
    structure.referencedBy.map(async (entry): Promise<ResolvedReference | null> => {
      const table = relatedRef(from, { schema: entry.schema, table: entry.table }, schemas);
      const key = (await load(table))?.foreignKeys.find((fk) => fk.name === entry.name);
      if (!key) return null;
      const implicit = key.referencedColumns.length === 0 || key.referencedColumns.some((c) => c === '');
      const referencedColumns = implicit ? (structure.primaryKey ?? []) : key.referencedColumns;
      if (referencedColumns.length !== key.columns.length) return null;
      return {
        table,
        constraint: key.name,
        columns: [...key.columns],
        referencedColumns: [...referencedColumns],
      };
    }),
  );
  return resolved.filter((reference) => reference !== null);
}

export type ReferenceBlock = 'inserted' | 'null' | 'tooMany';

/**
 * The filter that finds the rows pointing at `rows`: `eq` on each referencing column for one row; for several,
 * `in` (a single-column key) or an OR of AND groups (a composite one), duplicates collapsed. `rows` are each selected
 * row's ORIGINAL values by column name (what other rows point at); `inserted`: whether any selected row is new.
 */
export function referenceFilter(
  ref: ResolvedReference,
  rows: readonly Record<string, CellValue>[],
  inserted: boolean,
): { filters: FilterGroup } | { blocked: ReferenceBlock } {
  if (inserted) return { blocked: 'inserted' };
  if (rows.length > REFERENCE_ROW_LIMIT) return { blocked: 'tooMany' };
  const keys: CellValue[][] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const values = ref.referencedColumns.map((column) => row[column] ?? null);
    if (values.some((value) => value === null)) return { blocked: 'null' };
    const id = JSON.stringify(values);
    if (seen.has(id)) continue;
    seen.add(id);
    keys.push(values);
  }
  const [first, ...rest] = keys;
  if (!first) return { blocked: 'null' };
  if (rows.length === 1 && rest.length === 0) return { filters: eqAll(ref.columns, first) };
  const [column] = ref.columns;
  if (ref.columns.length === 1 && column !== undefined)
    return {
      filters: group('and', [
        condition(
          column,
          'in',
          keys.map((values) => values[0] ?? null),
        ),
      ]),
    };
  return {
    filters: group(
      'or',
      keys.map((values) => eqAll(ref.columns, values)),
    ),
  };
}

/** A RowReference for the active row: Count is an exact table.count; Open runs the owner's opener. */
export function rowReference(
  core: { table: Pick<CoreClient['table'], 'count'> },
  open: (ref: ObjectRef, filters: FilterGroup) => Promise<void>,
  ref: ResolvedReference,
  filters: FilterGroup,
): RowReference {
  return {
    table: ref.table,
    constraint: ref.constraint,
    columns: ref.columns,
    count: async (signal) =>
      (await core.table.count({ ref: ref.table, filters, mode: 'exact' }, { signal })).count,
    open: () => open(ref.table, filters),
  };
}
