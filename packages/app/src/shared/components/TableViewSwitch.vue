<script setup lang="ts">
import type { ObjectRef } from '@suite/contracts';
import { CommonTabs, CommonTabsList, CommonTabsTrigger } from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';

// A table's Data / Structure switch (UI-15, boards NebStructure and NebRowDetail; UI-21, board NebTable): the table tab
// and the structure tab of the same table, as segmented tabs. The arrows move between them and Enter or Space picks
// (manual activation), so moving focus opens nothing. Picking the other side opens (or focuses) its tab through the
// command, so neither feature imports the other.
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
  <CommonTabs :model-value="current" activation-mode="manual" @update:model-value="pick">
    <CommonTabsList
      variant="segmented"
      :aria-label="t('database.tableView.label')"
      :data-testid="`${testIdPrefix}.view`"
    >
      <CommonTabsTrigger value="data" :data-testid="`${testIdPrefix}.view.data`">
        {{ t('database.tableView.data') }}
      </CommonTabsTrigger>
      <CommonTabsTrigger value="structure" :data-testid="`${testIdPrefix}.view.structure`">
        {{ t('database.tableView.structure') }}
      </CommonTabsTrigger>
    </CommonTabsList>
  </CommonTabs>
</template>
