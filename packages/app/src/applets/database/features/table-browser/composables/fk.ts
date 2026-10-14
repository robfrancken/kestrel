import type { CellValue, EditValue, ObjectRef, TableStructure } from '@suite/contracts';
import type { GridMenuItem } from '@suite/grid';
import { computed, markRaw, shallowRef, watch, type ComputedRef, type ShallowRef } from 'vue';

import {
  createForeignKeyLookup,
  fkDisplayKey,
  narrowestKey,
  REFERENCE_MENU_LIMIT,
  REFERENCE_ROW_LIMIT,
  referenceFilter,
  relatedRef,
  resolveReferences,
  rowReference,
  type ReferenceBlock,
  type ResolvedReference,
} from '../../../../../shared/foreign-keys';
import type {
  FeatureContext,
  ForeignKeyLookup,
  ForeignKeyOption,
  RowReference,
} from '../../../../../shell/types';
import type { TableTabController } from '../stores/table-tabs';
import { plain } from '../types';

// Foreign keys in a table tab (database 1.x §3, DATA-12, DATA-13): a lookup per foreign key once the structure is in
// (the referenced table's structure and the saved display column load in the background; the page never waits),
// the foreign keys that point at this table with the grid menu's Referenced by, and staging a pick on every column
// of the key as one undo step.

export interface TableForeignKeys {
  /** Columns whose narrowest key is loaded and has no generated column: they get the picker (grid column keys). */
  readonly pickerColumns: ComputedRef<ReadonlySet<string>>;
  /** The picker's lookup for a column; null until loaded, or when the column is in no key. */
  lookup(columnKey: string): ForeignKeyLookup | null;
  /** Whether every column of the column's key takes NULL (the picker offers NULL). */
  allowsNull(columnKey: string): boolean;
  /** The foreign keys that point at this table, resolved; null until loaded. */
  readonly references: ShallowRef<ResolvedReference[] | null>;
  /** Stages a pick on `row`: every column of the key (NULL when `option` is null), as one undo step. */
  pick(row: number, lookup: ForeignKeyLookup, option: ForeignKeyOption | null): void;
  /** Why Referenced by can't filter on `rows`, or the filter for each reference. */
  referenceTargets(
    rows: number[],
  ): { blocked: ReferenceBlock } | { reference: ResolvedReference; open(): Promise<void> }[];
  /** RowReferences for one row (row detail); [] when there are none or the row can't be referenced. */
  rowReferences(row: number): RowReference[];
  /** The grid menu's Referenced by ▸ for `rows`: one item per key, or one disabled item saying why; null when none. */
  menu(rows: number[]): GridMenuItem | null;
  /** The palette's Referenced by dialog (`tableBrowser.showReferencedBy`) is open. */
  readonly dialogOpen: ShallowRef<boolean>;
  dispose(): void;
}

export function createTableForeignKeys(
  ctx: FeatureContext,
  controller: Pick<
    TableTabController,
    'payload' | 'structure' | 'gridColumns' | 'source' | 'edits' | 'editing' | 'result'
  >,
): TableForeignKeys {
  /** The referenced tables' structures and saved display choices, by constraint name, for the structure loaded. */
  const targets = shallowRef<
    ReadonlyMap<string, { target: TableStructure; ref: ObjectRef; override: string | null }>
  >(new Map());
  const references = shallowRef<ResolvedReference[] | null>(null);
  const lookups = new Map<string, ForeignKeyLookup>();
  const schemas = (): boolean => ctx.context.get('connection.capabilities')?.schemas ?? true;
  const from = (): ObjectRef => plain(controller.payload.value.ref);

  async function load(structure: TableStructure): Promise<void> {
    const loaded = new Map<string, { target: TableStructure; ref: ObjectRef; override: string | null }>();
    await Promise.all(
      structure.foreignKeys.map(async (fk) => {
        const ref = relatedRef(from(), { schema: fk.referencedSchema, table: fk.referencedTable }, schemas());
        const [target, saved] = await Promise.all([
          ctx.core.schema.table({ ref }).catch(() => null),
          ctx.core.uiState.get({ key: fkDisplayKey(ref.connectionId, ref) }).catch(() => ({ value: null })),
        ]);
        if (target)
          loaded.set(fk.name, {
            target: markRaw(target),
            ref,
            override: typeof saved.value === 'string' ? saved.value : null,
          });
      }),
    );
    if (controller.structure.value === structure) targets.value = loaded;
  }

  async function resolve(structure: TableStructure): Promise<void> {
    const resolved = await resolveReferences({
      from: from(),
      structure,
      schemas: schemas(),
      loadStructure: (ref) => ctx.core.schema.table({ ref: plain(ref) }),
    }).catch(() => []);
    if (controller.structure.value === structure) references.value = resolved;
  }

  const stop = watch(
    () => controller.structure.value,
    (structure) => {
      lookups.clear();
      targets.value = new Map();
      references.value = null;
      if (!structure) return;
      void load(structure);
      void resolve(structure);
    },
    { immediate: true },
  );

  const columnByName = (name: string) => controller.gridColumns.value.find((column) => column.name === name);
  const keyOf = (columnKey: string) => {
    const structure = controller.structure.value;
    const name = controller.gridColumns.value.find((column) => column.key === columnKey)?.name;
    return structure && name !== undefined ? narrowestKey(structure, name) : null;
  };

  const pickerColumns = computed<ReadonlySet<string>>(() => {
    const structure = controller.structure.value;
    const loaded = targets.value;
    const keys = new Set<string>();
    if (!structure) return keys;
    const generated = new Set(structure.columns.filter((c) => c.generated !== null).map((c) => c.name));
    for (const column of controller.gridColumns.value) {
      const key = narrowestKey(structure, column.name)?.key;
      if (!key || !loaded.has(key.name)) continue;
      if (key.columns.every((name) => !generated.has(name) && columnByName(name) !== undefined))
        keys.add(column.key);
    }
    return keys;
  });

  function lookup(columnKey: string): ForeignKeyLookup | null {
    if (!pickerColumns.value.has(columnKey)) return null;
    const key = keyOf(columnKey)?.key;
    const loaded = key ? targets.value.get(key.name) : undefined;
    if (!key || !loaded) return null;
    let found = lookups.get(key.name);
    if (!found) {
      const keyColumns = key.columns.flatMap((name) => {
        const column = columnByName(name);
        return column ? [column] : [];
      });
      found = markRaw(
        createForeignKeyLookup(ctx.core, {
          foreignKey: key,
          keyColumns,
          target: loaded.target,
          targetRef: loaded.ref,
          override: loaded.override,
          otherKeys: (column) => (keyOf(column)?.others ?? []).map((other) => other.name),
        }),
      );
      lookups.set(key.name, found);
    }
    return found;
  }

  /** A row's original values by column name: what other rows point at, whatever is staged. */
  function originals(row: number): Record<string, CellValue> | null {
    const values = controller.edits.snapshot().originals.get(row) ?? controller.source.value?.getRow(row);
    if (!values) return null;
    const byName: Record<string, CellValue> = {};
    controller.gridColumns.value.forEach((column, i) => {
      if (!(column.name in byName)) byName[column.name] = values[i] ?? null;
    });
    return byName;
  }

  const inserted = (rows: number[]): boolean => {
    const count = controller.source.value?.rowCount.value ?? 0;
    return rows.some((row) => row >= count);
  };

  const opener = (ref: ObjectRef, filters: Parameters<typeof rowReference>[3]) =>
    ctx.commands
      .execute('tableBrowser.open', { ref: plain(ref), filters: plain(filters), newTab: true })
      .then(() => undefined);

  const t = (key: string, params?: Record<string, unknown>): string => ctx.i18n.t(key, params);

  const foreignKeys: TableForeignKeys = {
    pickerColumns,
    lookup,
    allowsNull(columnKey) {
      const key = keyOf(columnKey)?.key;
      return key !== undefined && key.columns.every((name) => columnByName(name)?.nullable !== false);
    },
    references,
    pick(row, picked, option) {
      const values: Record<string, EditValue> = {};
      for (const column of picked.columns) values[column] = option ? (option.values[column] ?? null) : null;
      controller.editing.setValues(row, values);
    },
    menu(rows) {
      if (!references.value?.length) return null;
      const label = t('tableBrowser.referencedBy.menu');
      const targets = foreignKeys.referenceTargets(rows);
      if ('blocked' in targets)
        return {
          type: 'submenu',
          label,
          items: [
            {
              type: 'item',
              id: 'referencedBy.blocked',
              label: t(`tableBrowser.referencedBy.blocked.${targets.blocked}`),
              disabled: true,
              run: () => undefined,
            },
          ],
        };
      const items: GridMenuItem[] = targets.slice(0, REFERENCE_MENU_LIMIT).map((target) => ({
        type: 'item',
        id: `referencedBy.${target.reference.constraint}`,
        label: t('tableBrowser.referencedBy.item', {
          table: target.reference.table.name,
          columns: target.reference.columns.join(', '),
        }),
        title: target.reference.constraint,
        run: () => void target.open().catch(() => undefined),
      }));
      if (targets.length > REFERENCE_MENU_LIMIT && ctx.commands.exists('structure.open'))
        items.push({
          type: 'item',
          id: 'referencedBy.structure',
          label: t('tableBrowser.referencedBy.allInStructure'),
          run: () => void ctx.commands.execute('structure.open', { ref: from() }).catch(() => undefined),
        });
      return { type: 'submenu', label, items };
    },
    referenceTargets(rows) {
      const resolved = references.value ?? [];
      const values = rows.flatMap((row) => {
        const found = originals(row);
        return found ? [found] : [];
      });
      if (rows.length > REFERENCE_ROW_LIMIT) return { blocked: 'tooMany' };
      const isNew = inserted(rows);
      const targets: { reference: ResolvedReference; open(): Promise<void> }[] = [];
      for (const reference of resolved) {
        const filter = referenceFilter(reference, values, isNew);
        // New rows block every key; a NULL blocks only the keys that point at that column.
        if ('blocked' in filter && filter.blocked !== 'null') return { blocked: filter.blocked };
        if ('filters' in filter)
          targets.push({ reference, open: () => opener(reference.table, filter.filters) });
      }
      return targets.length === 0 && resolved.length > 0 ? { blocked: 'null' } : targets;
    },
    rowReferences(row) {
      const values = originals(row);
      if (!values || inserted([row])) return [];
      return (references.value ?? []).flatMap((reference) => {
        const filter = referenceFilter(reference, [values], false);
        return 'filters' in filter ? [rowReference(ctx.core, opener, reference, filter.filters)] : [];
      });
    },
    dialogOpen: shallowRef(false),
    dispose() {
      stop();
      lookups.clear();
    },
  };
  return foreignKeys;
}
