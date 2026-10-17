<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { PasteRowsDialog, pasteRowsLabels } from '#app/shared/edits';
import type { TableTabController } from '../stores/table-tabs';

// "Paste as new rows" for the tab (database 1.x §4.1, DATA-15): the shared preview over the grid's visible columns;
// Add stages the rows as inserts through the tab's editing.
const props = defineProps<{ controller: TableTabController }>();
const { t } = useI18n();
const text = computed(() => props.controller.pastePrompt.value);
const labels = computed(() => pasteRowsLabels(t, 'tableBrowser.pasteRows'));
const visible = computed(() => (text.value === null ? [] : props.controller.editing.visibleColumns()));
</script>

<template>
  <PasteRowsDialog
    :open="text !== null"
    :text="text ?? ''"
    :visible="visible"
    :table="controller.payload.value.ref.name"
    :labels="labels"
    @add="(plan) => controller.editing.addPastedRows(plan)"
    @cancel="controller.pastePrompt.value = null"
  />
</template>
