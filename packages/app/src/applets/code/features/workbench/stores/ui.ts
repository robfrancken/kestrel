import { defineStore } from 'pinia';
import { shallowRef } from 'vue';

// The workbench's dialogs: Configure target… opens for one Project environment.

export const useWorkbenchUiStore = defineStore('code.ui', () => {
  const targetDialog = shallowRef<{ projectId: string; environmentKey: string } | null>(null);
  return { targetDialog };
});
