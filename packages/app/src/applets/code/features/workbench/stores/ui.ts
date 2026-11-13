import { defineStore } from 'pinia';
import { shallowRef } from 'vue';

import { connectionPickerState } from '#app/shared/connection-pick/picker';

// The workbench's dialogs: Configure target… opens for one Project environment; the connection picker (query-lens
// design §4.2) asks which connection a query opens on, and the hand-off waits for the answer. Past runs (UI design
// pass v2, board "ComHistory") shows in the main area until a tab is shown.

export const useWorkbenchUiStore = defineStore('code.ui', () => {
  const targetDialog = shallowRef<{ projectId: string; environmentKey: string } | null>(null);
  const pastRuns = shallowRef(false);
  const { current: connectionPicker, pick: pickConnection } = connectionPickerState();

  return { targetDialog, pastRuns, connectionPicker, pickConnection };
});
