<script setup lang="ts">
import { defineAsyncComponent, reactive, watch } from 'vue';

import { useTransferUiStore, type TransferDialog } from '../stores/ui';

// The feature's dialogs, mounted by an empty status bar item: the shell has no other place a feature can put a
// dialog, and transfer always works on an open connection, so the workspace (and its status bar) is showing.
// Each dialog's code loads the first time it opens and the dialog stays mounted after that: the status bar is there
// from start-up, the dialogs rarely are (PERF-2, #62).

const DIALOGS = {
  export: defineAsyncComponent(() => import('./ExportDialog.vue')),
  importCsv: defineAsyncComponent(() => import('./import/ImportWizard.vue')),
  runSqlFile: defineAsyncComponent(() => import('./RunSqlFileDialog.vue')),
  backup: defineAsyncComponent(() => import('./BackupDialog.vue')),
  restore: defineAsyncComponent(() => import('./RestoreDialog.vue')),
} satisfies Record<TransferDialog['kind'], unknown>;

const ui = useTransferUiStore();
const mounted = reactive(new Set<TransferDialog['kind']>());
watch(
  () => ui.dialog?.kind,
  (kind) => {
    if (kind) mounted.add(kind);
  },
  { immediate: true },
);
</script>

<template>
  <span class="hidden" data-testid="transfer.overlay" />
  <template v-for="(dialog, kind) in DIALOGS" :key="kind">
    <component :is="dialog" v-if="mounted.has(kind)" />
  </template>
</template>
