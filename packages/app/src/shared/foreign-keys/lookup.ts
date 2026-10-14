import {
  isSuiteError,
  suiteError,
  type CellValue,
  type FilterGroup,
  type ForeignKeyDef,
  type ObjectRef,
  type SortSpec,
  type TableStructure,
} from '@suite/contracts';
import type { GridColumn } from '@suite/grid';
import type { CoreClient } from '@suite/rpc';
import { shallowRef } from 'vue';

import type { ForeignKeyLookup, ForeignKeyOption } from '../../shell/types';
import { isDefault, parseCellText } from '../edits';
import { cellText } from './cell-text';
import { displayChoices, fkDisplayKey, KEYS_ONLY, pickDisplayColumn } from './display';
import { condition, eqAll, group } from './filters';

// Foreign-key lookups (database 1.x §3.4, E1): the referenced table searched through table.page — an `app` read on
// the `browse` session, so gated and in the console log — with only the key and display columns, sorted by the key,
// at most 50 rows. Every result is closed, whatever happens; a stale search is aborted (the core cancels it); a
// slow one times out.

export const LOOKUP_LIMIT = 50;
export const LOOKUP_TIMEOUT_MS = 5_000;

export type LookupCore = {
  table: Pick<CoreClient['table'], 'page'>;
  results: Pick<CoreClient['results'], 'close'>;
  uiState: Pick<CoreClient['uiState'], 'set'>;
};

export interface LookupInput {
  /** The narrowest key containing the column (`narrowestKey`). */
  foreignKey: ForeignKeyDef;
  /** This row's grid columns for `foreignKey.columns`, in key order. */
  keyColumns: readonly GridColumn[];
  /** The referenced table (schema.table, cached by the core). */
  target: TableStructure;
  /** `relatedRef(…)` of the key. */
  targetRef: ObjectRef;
  /** The saved display choice (uiState), read by the owner. */
  override: string | null;
  /** The constraint names of the other keys a column is in (row detail lists them). */
  otherKeys?: (columnKey: string) => readonly string[];
  timeoutMs?: number;
}

const OTHER_KEYS = Symbol('otherKeys');
type WithOtherKeys = ForeignKeyLookup & { readonly [OTHER_KEYS]?: (columnKey: string) => readonly string[] };

/** `lookup`, telling row detail the other keys each column is in: only the owner knows the table. */
export function withOtherKeys<T extends ForeignKeyLookup>(
  lookup: T,
  of: (columnKey: string) => readonly string[],
): T {
  return Object.assign(lookup, { [OTHER_KEYS]: of });
}

/** The constraint names of the other keys `columnKey` is in, besides the one `lookup` fills; [] when unknown. */
export const otherKeys = (lookup: ForeignKeyLookup, columnKey: string): readonly string[] =>
  (lookup as WithOtherKeys)[OTHER_KEYS]?.(columnKey) ?? [];

/** The key containing `column` with the fewest columns, then the first constraint name; and the others. */
export function narrowestKey(
  structure: Pick<TableStructure, 'foreignKeys'>,
  column: string,
): { key: ForeignKeyDef; others: ForeignKeyDef[] } | null {
  const [key, ...others] = structure.foreignKeys
    .filter((fk) => fk.columns.includes(column))
    .sort((a, b) => a.columns.length - b.columns.length || a.name.localeCompare(b.name));
  return key ? { key, others } : null;
}

const sameKey = (a: readonly CellValue[], b: readonly CellValue[]): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

export function createForeignKeyLookup(core: LookupCore, input: LookupInput): ForeignKeyLookup {
  const { foreignKey, keyColumns, target, targetRef } = input;
  const referenced = foreignKey.referencedColumns;
  const timeoutMs = input.timeoutMs ?? LOOKUP_TIMEOUT_MS;
  const choices = displayChoices(target, referenced);
  const display = shallowRef(pickDisplayColumn(target, referenced, input.override));
  const sort: SortSpec[] = referenced.map((column) => ({ column, direction: 'asc' }));

  /** The exact key a single-column key's text names, or undefined when the text isn't one. */
  function exactKey(text: string): CellValue | undefined {
    const column = keyColumns[0];
    if (referenced.length !== 1 || !column) return undefined;
    const parsed = parseCellText(text, {
      kind: column.kind,
      nullable: column.nullable ?? null,
      typeName: column.typeName,
      enumValues: column.enumValues ?? null,
    });
    if (!('value' in parsed) || parsed.value === null || isDefault(parsed.value)) return undefined;
    return parsed.value;
  }

  async function read(
    filters: FilterGroup | null,
    limit: number,
    columns: string[],
    signal: AbortSignal,
  ): Promise<CellValue[][]> {
    const { result, rows } = await core.table.page(
      { ref: targetRef, filters, sort, offset: 0, limit, columns },
      { signal },
    );
    void core.results.close({ resultIds: [result.resultId] }).catch(() => undefined);
    return rows;
  }

  function option(row: readonly CellValue[], shown: string | null): ForeignKeyOption {
    const values: Record<string, CellValue> = {};
    keyColumns.forEach((column, i) => (values[column.key] = row[i] ?? null));
    const label = shown === null ? null : (row[referenced.length] ?? null);
    return { values, label: label === null ? null : cellText(label).full };
  }

  const lookup: ForeignKeyLookup = {
    target: targetRef,
    columns: keyColumns.map((column) => column.key),
    displayColumns: choices,
    displayColumn: () => display.value,
    setDisplayColumn(name) {
      if (name !== null && !choices.includes(name)) return;
      display.value = name;
      void core.uiState
        .set({ key: fkDisplayKey(targetRef.connectionId, targetRef), value: name ?? KEYS_ONLY })
        .catch(() => undefined);
    },
    async search(text, signal) {
      if (signal.aborted) throw suiteError('CANCELLED', 'Cancelled');
      const shown = display.value;
      const columns = shown === null ? [...referenced] : [...referenced, shown];
      const needle = text.trim();
      const controller = new AbortController();
      const cancel = (): void => controller.abort();
      signal.addEventListener('abort', cancel, { once: true });
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs);
      const exact = needle === '' ? undefined : exactKey(needle);
      const reads: Promise<CellValue[][]>[] = [];
      if (needle === '') reads.push(read(null, LOOKUP_LIMIT, columns, controller.signal));
      if (exact !== undefined) reads.push(read(eqAll(referenced, [exact]), 1, columns, controller.signal));
      if (needle !== '' && shown !== null)
        reads.push(
          read(
            group('and', [condition(shown, 'contains', needle)]),
            LOOKUP_LIMIT,
            columns,
            controller.signal,
          ),
        );
      try {
        const found = await Promise.all(reads);
        if (controller.signal.aborted) throw suiteError('CANCELLED', 'Cancelled');
        const rows: CellValue[][] = [];
        for (const row of found.flat()) {
          const key = row.slice(0, referenced.length);
          if (!rows.some((kept) => sameKey(kept.slice(0, referenced.length), key))) rows.push(row);
        }
        return rows.slice(0, LOOKUP_LIMIT).map((row) => option(row, shown));
      } catch (error) {
        // One read failed: stop the other one too.
        controller.abort();
        if (timedOut)
          throw suiteError('TIMEOUT', `Searching ${targetRef.name} timed out`, { retryable: true });
        throw isSuiteError(error) || !signal.aborted ? error : suiteError('CANCELLED', 'Cancelled');
      } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
      }
    },
  };
  return input.otherKeys ? withOtherKeys(lookup, input.otherKeys) : lookup;
}
