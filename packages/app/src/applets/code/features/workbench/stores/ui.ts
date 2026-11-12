import { defineStore } from 'pinia';
import { shallowRef } from 'vue';

import { connectionPickerState } from '#app/shared/connection-pick/picker';

// The workbench's dialogs: Configure target… opens for one Project environment; the connection picker (query-lens
// design §4.2) asks which connection a query opens on, and the hand-off waits for the answer.

export const useWorkbenchUiStore = defineStore('code.ui', () => {
  const targetDialog = shallowRef<{ projectId: string; environmentKey: string } | null>(null);
  const { current: connectionPicker, pick: pickConnection } = connectionPickerState();

  return { targetDialog, connectionPicker, pickConnection };
});
