import type { ObjectRef } from '@suite/contracts';

/** The import page's tab type (UI-15): the CSV import as a page, not a dialog. */
export const IMPORT_TAB = 'transfer.import';

/** The import tab's payload: the table it imports into, or null to choose one (or a new table) on the page. */
export interface ImportPayload {
  ref: ObjectRef | null;
}
