import type { TableStructure } from '@suite/contracts';
import { defineStore } from 'pinia';
import { computed, reactive, shallowRef, type ComputedRef, type ShallowRef } from 'vue';

import {
  diffDraft,
  draftOf,
  emptyColumn,
  type CheckDraft,
  type ColumnDraft,
  type ForeignKeyDraft,
  type IndexDraft,
  type StagedChange,
  type TableDraft,
  type UniqueDraft,
} from '../composables/diff';

// The staged edits of one structure tab (WP 2.4 item 2): the draft the forms edit, the base it was built from, and
// the TableChange[] between them, recomputed on every edit. Undo resets the one thing a change came from.

export type RowState = 'unchanged' | 'added' | 'changed' | 'dropped';

export interface StagedEditor {
  /** The structure the draft was built from. */
  readonly structure: ShallowRef<TableStructure>;
  readonly base: ShallowRef<TableDraft>;
  readonly draft: TableDraft;
  readonly changes: ComputedRef<StagedChange[]>;
  readonly columnReorder: boolean;
  addColumn(): ColumnDraft;
  addIndex(): IndexDraft;
  addForeignKey(): ForeignKeyDraft;
  addCheck(): CheckDraft;
  addUnique(): UniqueDraft;
  /** Moves a new column to `to` (an index in draft.columns). */
  moveColumn(key: string, to: number): void;
  undo(id: string): void;
  discardAll(): void;
  /** Starts over from a freshly loaded structure, dropping every staged edit. */
  reset(structure: TableStructure): void;
  stateOf(prefix: 'column' | 'index' | 'foreignKey' | 'check' | 'unique', key: string): RowState;
}

type Named = { key: string; original: string | null };

export function createStagedEditor(
  structure: TableStructure,
  options: { columnReorder: boolean },
): StagedEditor {
  const current = shallowRef(structure);
  const base = shallowRef(draftOf(structure));
  const draft = reactive<TableDraft>(structuredClone(base.value));
  // New items are numbered per kind (new1, new2…), which also names them in test ids.
  const added = new Map<string, number>();
  const nextKey = (kind: string): string => {
    const n = (added.get(kind) ?? 0) + 1;
    added.set(kind, n);
    return `new${n}`;
  };

  const changes = computed(() => diffDraft(base.value, draft, { columnReorder: options.columnReorder }));

  function replaceDraft(next: TableDraft): void {
    draft.columns = next.columns;
    draft.indexes = next.indexes;
    draft.foreignKeys = next.foreignKeys;
    draft.checks = next.checks;
    draft.uniques = next.uniques;
    draft.comment = next.comment;
  }

  /** Restores one item of a list from the base, or removes it when it's new. */
  function restore<T extends Named>(items: T[], baseItems: readonly T[], key: string): T[] {
    const original = baseItems.find((item) => item.key === key);
    if (!original) return items.filter((item) => item.key !== key);
    return items.map((item) => (item.key === key ? structuredClone(original) : item));
  }

  const editor: StagedEditor = {
    structure: current,
    base,
    draft,
    changes,
    columnReorder: options.columnReorder,
    addColumn() {
      const column = emptyColumn();
      column.key = nextKey('column');
      draft.columns.push(column);
      return column;
    },
    addIndex() {
      const index: IndexDraft = {
        key: nextKey('index'),
        original: null,
        name: '',
        columns: [
          { name: draft.columns.find((c) => !c.dropped)?.name ?? null, expression: null, order: null },
        ],
        unique: false,
        method: '',
        where: '',
        concurrently: false,
        dropped: false,
      };
      draft.indexes.push(index);
      return index;
    },
    addForeignKey() {
      const fk: ForeignKeyDraft = {
        key: nextKey('foreignKey'),
        original: null,
        name: '',
        columns: [''],
        referencedSchema: current.value.ref.schema,
        referencedTable: '',
        referencedColumns: [''],
        onUpdate: 'noAction',
        onDelete: 'noAction',
        dropped: false,
      };
      draft.foreignKeys.push(fk);
      return fk;
    },
    addCheck() {
      const check: CheckDraft = {
        key: nextKey('check'),
        original: null,
        name: '',
        expression: '',
        dropped: false,
      };
      draft.checks.push(check);
      return check;
    },
    addUnique() {
      const unique: UniqueDraft = {
        key: nextKey('unique'),
        original: null,
        name: '',
        columns: [''],
        dropped: false,
      };
      draft.uniques.push(unique);
      return unique;
    },
    moveColumn(key, to) {
      const from = draft.columns.findIndex((c) => c.key === key);
      const column = draft.columns[from];
      if (!column || column.original !== null) return;
      const target = Math.max(0, Math.min(to, draft.columns.length - 1));
      draft.columns.splice(from, 1);
      draft.columns.splice(target, 0, column);
    },
    undo(id) {
      const [kind, key = '', part] = id.split(':');
      const b = base.value;
      switch (kind) {
        case 'column': {
          const column = draft.columns.find((c) => c.key === key);
          const original = b.columns.find((c) => c.key === key);
          if (!column) return;
          if (!original || part === 'add') {
            draft.columns = draft.columns.filter((c) => c.key !== key);
            return;
          }
          if (part === 'drop') column.dropped = false;
          else if (part === 'rename') column.name = original.name;
          else if (part === 'alter') {
            const {
              type,
              nullable,
              default: value,
              autoIncrement,
              comment,
              collation,
            } = structuredClone(original);
            Object.assign(column, { type, nullable, default: value, autoIncrement, comment, collation });
          }
          return;
        }
        case 'primaryKey':
          for (const column of draft.columns)
            column.primaryKey = b.columns.find((c) => c.key === column.key)?.primaryKey ?? false;
          return;
        case 'index':
          draft.indexes = restore(draft.indexes, b.indexes, key);
          return;
        case 'foreignKey':
          draft.foreignKeys = restore(draft.foreignKeys, b.foreignKeys, key);
          return;
        case 'check':
          draft.checks = restore(draft.checks, b.checks, key);
          return;
        case 'unique':
          draft.uniques = restore(draft.uniques, b.uniques, key);
          return;
        case 'comment':
          draft.comment = b.comment;
          return;
      }
    },
    discardAll() {
      replaceDraft(structuredClone(base.value));
    },
    reset(next) {
      current.value = next;
      base.value = draftOf(next);
      replaceDraft(structuredClone(base.value));
    },
    stateOf(prefix, key) {
      const own = `${prefix}:${key}`;
      const ids = changes.value.map((c) => c.id).filter((id) => id === own || id.startsWith(`${own}:`));
      if (ids.length === 0) return 'unchanged';
      const kinds = changes.value.filter((c) => ids.includes(c.id)).map((c) => c.change.kind);
      if (kinds.some((k) => k.startsWith('add')) && !kinds.some((k) => k.startsWith('drop'))) return 'added';
      if (kinds.every((k) => k.startsWith('drop'))) return 'dropped';
      return 'changed';
    },
  };
  return editor;
}

/** The editors of the open structure tabs, by tab id (spec 03 §6: per-tab state, disposed with the tab). */
export const useStagedStore = defineStore('structure.staged', () => {
  const editors = shallowRef(new Map<string, { editor: StagedEditor; dirty: () => boolean }>());
  return {
    get: (tabId: string): StagedEditor | undefined => editors.value.get(tabId)?.editor,
    /** `dirty` overrides "has staged changes" (create mode counts the table name and its starter column). */
    set(tabId: string, editor: StagedEditor, dirty?: () => boolean): void {
      editors.value = new Map(editors.value).set(tabId, {
        editor,
        dirty: dirty ?? (() => editor.changes.value.length > 0),
      });
    },
    dispose(tabId: string): void {
      const next = new Map(editors.value);
      next.delete(tabId);
      editors.value = next;
    },
    /** Whether closing the tab would lose work (asked before closing it). */
    dirty: (tabId: string): boolean => editors.value.get(tabId)?.dirty() ?? false,
  };
});
