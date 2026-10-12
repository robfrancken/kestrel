import type { ExportSource, ObjectRef } from '@suite/contracts';
import { defineStore } from 'pinia';
import { shallowRef } from 'vue';

// Which of the feature's dialogs is open. One at a time: each command replaces whatever was showing.

export type TransferDialog =
  | { kind: 'export'; source: ExportSource }
  | { kind: 'importCsv'; connectionId: string; ref: ObjectRef | null }
  | { kind: 'runSqlFile'; connectionId: string }
  | { kind: 'backup'; connectionId: string }
  | { kind: 'restore'; connectionId: string };

export const useTransferUiStore = defineStore('transfer.ui', () => {
  const dialog = shallowRef<TransferDialog | null>(null);
  /** Bumped on every open, so a dialog re-opened with the same source starts fresh. */
  const opened = shallowRef(0);

  function open(next: TransferDialog): void {
    dialog.value = next;
    opened.value += 1;
  }

  function close(): void {
    dialog.value = null;
  }

  return { dialog, opened, open, close };
});
