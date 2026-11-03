<script setup lang="ts">
import type { ColumnMeta, FilterGroup as FilterGroupModel } from '@suite/contracts';
import { CommonButton, CommonCheckbox, CommonNativeSelect, CommonNativeSelectOption } from '@suite/ui-kit';
import { X } from '@lucide/vue';
import { useI18n } from 'vue-i18n';

import { findItem, removeItem } from '#app/applets/database/features/table-browser/composables/operators';
import type { TableTabController } from '#app/applets/database/features/table-browser/stores/table-tabs';
import FilterCondition from './FilterCondition.vue';

// A group of conditions joined by AND or OR (WP 2.2 item 4); groups nest. The root group can't be disabled or
// removed.
const props = defineProps<{
  group: FilterGroupModel;
  controller: TableTabController;
  columns: ColumnMeta[];
  root?: boolean;
}>();
const { t } = useI18n();

function edit(change: (group: FilterGroupModel) => void): void {
  props.controller.updateDraft((draft) => {
    const found = findItem(draft, props.group.id);
    if (found?.type === 'group') change(found);
  });
}

const setOp = (value: string): void => edit((g) => void (g.op = value === 'or' ? 'or' : 'and'));
</script>

<template>
  <div
    class="flex flex-col gap-1.5"
    :class="root ? '' : 'border-l-2 pl-2'"
    :data-testid="`tableBrowser.filters.group.${group.id}`"
  >
    <div class="flex items-center gap-1.5">
      <CommonCheckbox
        v-if="!root"
        :model-value="group.enabled"
        :aria-label="t('tableBrowser.filters.enabled')"
        :data-testid="`tableBrowser.filters.enabled.${group.id}`"
        @update:model-value="(on) => edit((g) => void (g.enabled = on === true))"
      />
      <CommonNativeSelect
        :model-value="group.op"
        class="h-7 py-0 pr-8 pl-2 text-xs"
        :aria-label="t('tableBrowser.filters.groupOp')"
        :data-testid="`tableBrowser.filters.groupOp.${group.id}`"
        @change="(e: Event) => setOp((e.target as HTMLSelectElement).value)"
      >
        <CommonNativeSelectOption value="and">{{ t('tableBrowser.filters.all') }}</CommonNativeSelectOption>
        <CommonNativeSelectOption value="or">{{ t('tableBrowser.filters.any') }}</CommonNativeSelectOption>
      </CommonNativeSelect>
      <template v-if="!root">
        <CommonButton
          size="xs"
          variant="ghost"
          :data-testid="`tableBrowser.filters.addTo.${group.id}`"
          @click="controller.addCondition(undefined, group.id)"
        >
          {{ t('tableBrowser.filters.add') }}
        </CommonButton>
        <CommonButton
          size="icon-xs"
          variant="ghost"
          :aria-label="t('tableBrowser.filters.removeGroup')"
          :title="t('tableBrowser.filters.removeGroup')"
          :data-testid="`tableBrowser.filters.remove.${group.id}`"
          @click="controller.updateDraft((draft) => void removeItem(draft, group.id))"
        >
          <X class="size-3" />
        </CommonButton>
      </template>
    </div>
    <template v-for="item in group.items" :key="item.id">
      <FilterCondition
        v-if="item.type === 'condition'"
        :condition="item"
        :controller="controller"
        :columns="columns"
      />
      <FilterGroup v-else :group="item" :controller="controller" :columns="columns" />
    </template>
  </div>
</template>
