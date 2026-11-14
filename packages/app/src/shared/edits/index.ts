import { createEditStore, type EditStore, type EditStoreOptions } from './store';

// The staged-edit module (WP 2.2 item 6; README.md). Any feature may import it; WP 3.1 reuses it for query results.

export { createEditStore, DEFAULT_DISPLAY, isDefault } from './store';
export type {
  CellRef,
  EditColumn,
  EditStore,
  EditStoreOptions,
  InsertedRow,
  PasteResult,
  Staged,
} from './store';
export { parseCellText, type ParsedCell, type PasteError, type PasteErrorCode } from './paste';
export { toRowChanges, toRowChangesWithOrigin, type ChangeOrigin } from './to-row-changes';
export {
  createEditCommit,
  type CommitOutcome,
  type EditCommit,
  type EditTarget,
  type ReviewState,
} from './commit';
export { describeChanges, type ChangeCell, type ChangeLine } from './describe';
export { default as ReviewDialog } from './ReviewDialog.vue';
export { createReview, reviewLabels, type ReviewController, type ReviewLabels } from './review';
export { validateStaged, type EditWarning } from './validate';
export { fetchRows, MAX_SELECTED_ROWS, selectedRows } from './selection';
export {
  bulkValues,
  createActiveRowBulk,
  createBulkLoader,
  stageOnRows,
  uniqueColumns,
  type BulkLoadInput,
} from './bulk';
export {
  addableRows,
  clipboardText,
  displayOrder,
  MAX_PASTE_ROWS,
  pasteRowsLabels,
  planPaste,
  remap,
  stagePaste,
  visibleEditColumns,
  type PasteMapping,
  type PastePlan,
  type PasteRow,
  type PasteRowsLabels,
} from './paste-rows';
export { default as PasteRowsDialog } from './PasteRowsDialog.vue';

const stores = new Map<string, EditStore>();

/** The store for a tab, created on first use. */
export function editStoreFor(tabId: string, options: EditStoreOptions): EditStore {
  let store = stores.get(tabId);
  if (!store) {
    store = createEditStore(options);
    stores.set(tabId, store);
  }
  return store;
}

/** The tab's store, if it has one. */
export const findEditStore = (tabId: string): EditStore | undefined => stores.get(tabId);

/** Forgets a tab's store (the tab closed). */
export function disposeEditStore(tabId: string): void {
  stores.delete(tabId);
}
