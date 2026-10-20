import type { ExportSource, ObjectRef } from '@suite/contracts';
import { defineStore } from 'pinia';
import { shallowRef } from 'vue';

import type { Failure } from '#app/shared/failure';

// Which of the feature's dialogs is open. One at a time: each command replaces whatever was showing.

export type TransferDialog =
  // `committed`: a query result with commits laid over it, whose stored rows are from before them.
  | { kind: 'export'; source: ExportSource; committed?: boolean }
  | { kind: 'importCsv'; connectionId: string; ref: ObjectRef | null }
  | { kind: 'runSqlFile'; connectionId: string }
  // `database`: the one an explorer node names; else the connection's current database.
  | { kind: 'backup'; connectionId: string; database?: string | null }
  | { kind: 'restore'; connectionId: string; database?: string | null };

export const useTransferUiStore = defineStore('transfer.ui', () => {
  const dialog = shallowRef<TransferDialog | null>(null);
  /** Reopening a SQLite connection after "replace with backup" failed: the error dialog with Reconnect (CONS-17). */
  const reopenFailure = shallowRef<{ connectionId: string; failure: Failure } | null>(null);
  /** Bumped on every open, so a dialog re-opened with the same source starts fresh. */
  const opened = shallowRef(0);

  function open(next: TransferDialog): void {
    dialog.value = next;
    opened.value += 1;
  }

  function close(): void {
    dialog.value = null;
  }

  return { dialog, opened, reopenFailure, open, close };
});
