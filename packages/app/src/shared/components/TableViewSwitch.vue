<script setup lang="ts">
import type { ObjectRef } from '@suite/contracts';
import { CommonToggleGroup, CommonToggleGroupItem } from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';

// A table's Data / Structure switch (UI-15, boards NebStructure and NebRowDetail): the table tab and the structure tab
// of the same table, as one segmented control in both headers. Picking the other side opens (or focuses) its tab
// through the command, so neither feature imports the other.
const props = defineProps<{ current: 'data' | 'structure'; tableRef: ObjectRef; testIdPrefix: string }>();
const shell = useShell();
const { t } = useI18n();

const COMMANDS = { data: 'tableBrowser.open', structure: 'structure.open' } as const;

function pick(value: unknown): void {
  if ((value !== 'data' && value !== 'structure') || value === props.current) return;
  void shell.commands.execute(COMMANDS[value], { ref: props.tableRef }).catch(() => undefined);
}
</script>

<template>
  <CommonToggleGroup
    type="single"
    variant="outline"
    :model-value="current"
    :aria-label="t('database.tableView.label')"
    :data-testid="`${testIdPrefix}.view`"
    @update:model-value="pick"
  >
    <CommonToggleGroupItem value="data" class="px-3" :data-testid="`${testIdPrefix}.view.data`">
      {{ t('database.tableView.data') }}
    </CommonToggleGroupItem>
    <CommonToggleGroupItem value="structure" class="px-3" :data-testid="`${testIdPrefix}.view.structure`">
      {{ t('database.tableView.structure') }}
    </CommonToggleGroupItem>
  </CommonToggleGroup>
</template>
