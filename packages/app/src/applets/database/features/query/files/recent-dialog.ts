import { shallowRef, type ShallowRef } from 'vue';

import type { FeatureContext } from '#app/shell/types';
import { openFilePaths } from './open-save';
import { loadRecent, updateRecent, type RecentFile } from './recent';

// The state behind RecentFilesDialog (database 1.x §6.1): shown by query.openRecentFile, reloaded from uiState each
// time it opens. Choosing a file opens it through query.openFile, which drops it from the list when it is gone.
// Clearing the list also has the core forget the files the user chose, except the file tabs of this window (passed,
// in case its layout isn't saved yet) and of every saved window (ROB-89): the others need the open or save dialog
// again. Another window's new file tab is in its saved layout at once: a window saves its layout as soon as a tab gains
// a file (open-save.ts, ROB-98).

export interface RecentFilesState {
  readonly open: ShallowRef<boolean>;
  readonly entries: ShallowRef<RecentFile[]>;
  show(): Promise<void>;
  /** The dialog closed (Escape, a click outside). */
  hide(): void;
  choose(path: string): void;
  clear(): void;
}

export function createRecentFiles(ctx: FeatureContext, onShow: () => void): RecentFilesState {
  const open = shallowRef(false);
  const entries = shallowRef<RecentFile[]>([]);
  return {
    open,
    entries,
    async show() {
      entries.value = await loadRecent(ctx.core).catch(() => []);
      onShow();
      open.value = true;
    },
    hide() {
      open.value = false;
    },
    choose(path) {
      open.value = false;
      void ctx.commands.execute('query.openFile', { path }).catch(() => undefined);
    },
    clear() {
      entries.value = [];
      void updateRecent(ctx.core, () => []).catch(() => undefined);
      void ctx.core.sqlFiles.forget({ keep: openFilePaths() }).catch(() => undefined);
    },
  };
}
