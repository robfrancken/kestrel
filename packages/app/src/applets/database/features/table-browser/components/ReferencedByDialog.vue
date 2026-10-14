<script setup lang="ts">
import {
  CommonCommandDialog,
  CommonCommandEmpty,
  CommonCommandGroup,
  CommonCommandInput,
  CommonCommandItem,
  CommonCommandList,
} from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import type { TableTabController } from '../stores/table-tabs';

// `tableBrowser.showReferencedBy` (database 1.x §3.1, DATA-13): the Referenced by choices for the selected rows, in
// a filterable list. Choosing one opens the referencing table filtered to the rows that point at them.
const props = defineProps<{ controller: TableTabController }>();
const { t } = useI18n();
const fk = props.controller.foreignKeys;

const open = computed({
  get: () => fk.dialogOpen.value,
  set: (value: boolean) => (fk.dialogOpen.value = value),
});
const targets = computed(() =>
  open.value ? fk.referenceTargets(props.controller.editing.selectedRows()) : [],
);
const blocked = computed(() => ('blocked' in targets.value ? targets.value.blocked : null));
const choices = computed(() => ('blocked' in targets.value ? [] : targets.value));

function choose(index: number): void {
  const choice = choices.value[index];
  if (!choice) return;
  open.value = false;
  void choice.open().catch(() => undefined);
}
</script>

<template>
  <CommonCommandDialog
    v-model:open="open"
    :title="t('tableBrowser.referencedBy.title')"
    :description="t('tableBrowser.referencedBy.description')"
  >
    <CommonCommandInput
      :placeholder="t('tableBrowser.referencedBy.filter')"
      data-testid="tableBrowser.referencedBy.filter"
    />
    <CommonCommandList data-testid="tableBrowser.referencedBy.list">
      <p
        v-if="blocked"
        class="text-muted-foreground px-3 py-6 text-center text-sm"
        data-testid="tableBrowser.referencedBy.blocked"
      >
        {{ t(`tableBrowser.referencedBy.blocked.${blocked}`) }}
      </p>
      <p
        v-else-if="choices.length === 0"
        class="text-muted-foreground px-3 py-6 text-center text-sm"
        data-testid="tableBrowser.referencedBy.none"
      >
        {{
          fk.references.value === null
            ? t('tableBrowser.referencedBy.loading')
            : t('tableBrowser.referencedBy.none')
        }}
      </p>
      <CommonCommandEmpty>{{ t('tableBrowser.referencedBy.noMatch') }}</CommonCommandEmpty>
      <CommonCommandGroup>
        <CommonCommandItem
          v-for="(choice, index) in choices"
          :key="choice.reference.constraint"
          :value="`${choice.reference.table.name} ${choice.reference.columns.join(' ')} ${choice.reference.constraint}`"
          :title="choice.reference.constraint"
          :data-testid="`tableBrowser.referencedBy.item.${choice.reference.constraint}`"
          @select="choose(index)"
        >
          {{
            t('tableBrowser.referencedBy.item', {
              table: choice.reference.table.name,
              columns: choice.reference.columns.join(', '),
            })
          }}
          <span class="text-muted-foreground ml-auto truncate text-xs">{{
            choice.reference.constraint
          }}</span>
        </CommonCommandItem>
      </CommonCommandGroup>
    </CommonCommandList>
  </CommonCommandDialog>
</template>
