<script setup lang="ts">
import type { TableStructure, TriggerDef } from '@suite/contracts';
import {
  CommonButton,
  CommonTable,
  CommonTableBody,
  CommonTableCell,
  CommonTableHead,
  CommonTableHeader,
  CommonTableRow,
} from '@suite/ui-kit';
import { computed } from 'vue';

import { useFeature, useT } from '#app/applets/database/features/structure/composables/context';

// Triggers (WP 2.4 item 1): the list with timing, events, enabled state and definition. Editing a trigger opens its
// definition in a query tab (structure.editDefinition), offered only while a query tab can be opened.
const props = defineProps<{ structure: TableStructure }>();
const feature = useFeature();
const t = useT();
const canEdit = computed(
  () => feature.commands.exists('query.newTab') && feature.commands.exists('structure.editDefinition'),
);

function edit(trigger: TriggerDef): void {
  void feature.commands.execute('structure.editDefinition', {
    ref: { ...props.structure.ref, name: trigger.name, kind: 'trigger' },
  });
}
</script>

<template>
  <div data-testid="structure.triggers">
    <p v-if="structure.triggers.length === 0" class="text-muted-foreground p-3 text-sm">
      {{ t('structure.triggers.empty') }}
    </p>
    <CommonTable v-else>
      <CommonTableHeader>
        <CommonTableRow>
          <CommonTableHead>{{ t('structure.triggers.name') }}</CommonTableHead>
          <CommonTableHead>{{ t('structure.triggers.timing') }}</CommonTableHead>
          <CommonTableHead>{{ t('structure.triggers.events') }}</CommonTableHead>
          <CommonTableHead>{{ t('structure.triggers.enabled') }}</CommonTableHead>
          <CommonTableHead>{{ t('structure.triggers.definition') }}</CommonTableHead>
          <CommonTableHead v-if="canEdit"
            ><span class="sr-only">{{ t('structure.triggers.edit') }}</span></CommonTableHead
          >
        </CommonTableRow>
      </CommonTableHeader>
      <CommonTableBody>
        <CommonTableRow
          v-for="trigger in structure.triggers"
          :key="trigger.name"
          :data-testid="`structure.trigger.${trigger.name}`"
        >
          <CommonTableCell class="font-mono">{{ trigger.name }}</CommonTableCell>
          <CommonTableCell>{{ trigger.timing }}</CommonTableCell>
          <CommonTableCell>{{ trigger.events.join(', ') }}</CommonTableCell>
          <CommonTableCell>{{
            trigger.enabled ? t('structure.columns.yes') : t('structure.columns.no')
          }}</CommonTableCell>
          <CommonTableCell class="max-w-96 truncate font-mono text-xs" :title="trigger.definition">{{
            trigger.definition
          }}</CommonTableCell>
          <CommonTableCell v-if="canEdit">
            <CommonButton
              size="sm"
              variant="outline"
              :data-testid="`structure.trigger.${trigger.name}.edit`"
              @click="edit(trigger)"
            >
              {{ t('structure.triggers.edit') }}
            </CommonButton>
          </CommonTableCell>
        </CommonTableRow>
      </CommonTableBody>
    </CommonTable>
  </div>
</template>
