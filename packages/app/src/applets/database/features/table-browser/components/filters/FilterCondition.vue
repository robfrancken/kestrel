<script setup lang="ts">
import type { CellValue, ColumnMeta, FilterCondition, FilterOperator } from '@suite/contracts';
import { CommonButton, CommonCheckbox, CommonNativeSelect, CommonNativeSelectOption } from '@suite/ui-kit';
import { Play, X } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import {
  findItem,
  operatorsFor,
  removeItem,
  valueShape,
} from '#app/applets/database/features/table-browser/composables/operators';
import type { TableTabController } from '#app/applets/database/features/table-browser/stores/table-tabs';
import ValueInput from './ValueInput.vue';

// One condition (WP 2.2 item 4): enabled, column, operator (only those valid for the column kind), value, its own
// Apply, and remove. A raw condition is SQL inserted verbatim inside parentheses.
const props = defineProps<{
  condition: FilterCondition;
  controller: TableTabController;
  columns: ColumnMeta[];
}>();
const { t } = useI18n();

const column = computed(() => props.columns.find((c) => c.name === props.condition.column) ?? null);
const operators = computed(() => (column.value ? operatorsFor(column.value.kind) : []));
const id = computed(() => props.condition.id);

function edit(change: (condition: FilterCondition) => void): void {
  props.controller.updateDraft((draft) => {
    const found = findItem(draft, id.value);
    if (found?.type === 'condition') change(found);
  });
}

function setColumn(name: string): void {
  const meta = props.columns.find((c) => c.name === name);
  edit((c) => {
    c.column = name;
    const valid = meta ? operatorsFor(meta.kind) : [];
    if (!valid.includes(c.operator)) c.operator = valid[0] ?? 'eq';
    c.value = null;
  });
}

function setOperator(operator: FilterOperator): void {
  edit((c) => {
    const reshaped = valueShape(c.operator) !== valueShape(operator);
    c.operator = operator;
    if (reshaped) c.value = null;
  });
}

const setValue = (value: CellValue | CellValue[] | null): void => edit((c) => void (c.value = value));
const setRaw = (sql: string): void => edit((c) => void (c.rawSql = sql));
</script>

<template>
  <div class="flex flex-wrap items-center gap-1.5" :data-testid="`tableBrowser.filters.condition.${id}`">
    <CommonCheckbox
      :model-value="condition.enabled"
      :aria-label="t('tableBrowser.filters.enabled')"
      :data-testid="`tableBrowser.filters.enabled.${id}`"
      @update:model-value="(on) => edit((c) => void (c.enabled = on === true))"
    />
    <span v-if="condition.operator === 'raw'" class="text-text-2 font-mono text-xs">
      {{ t('tableBrowser.filters.raw') }}
    </span>
    <template v-else>
      <CommonNativeSelect
        :model-value="condition.column ?? ''"
        class="h-7 py-0 pr-8 pl-2 text-xs"
        :aria-label="t('tableBrowser.filters.column')"
        :data-testid="`tableBrowser.filters.column.${id}`"
        @change="(e: Event) => setColumn((e.target as HTMLSelectElement).value)"
      >
        <CommonNativeSelectOption v-for="c in columns" :key="c.name" :value="c.name">
          {{ c.name }}
        </CommonNativeSelectOption>
      </CommonNativeSelect>
      <CommonNativeSelect
        :model-value="condition.operator"
        class="h-7 py-0 pr-8 pl-2 text-xs"
        :aria-label="t('tableBrowser.filters.operator')"
        :data-testid="`tableBrowser.filters.operator.${id}`"
        @change="(e: Event) => setOperator((e.target as HTMLSelectElement).value as FilterOperator)"
      >
        <CommonNativeSelectOption v-for="op in operators" :key="op" :value="op">
          {{ t(`tableBrowser.operator.${op}`) }}
        </CommonNativeSelectOption>
      </CommonNativeSelect>
    </template>
    <ValueInput
      :condition="condition"
      :column="column"
      :focus="controller.focusRequest.value === id"
      @change="setValue"
      @raw="setRaw"
      @apply="controller.applyDraft()"
      @focused="controller.clearFocusRequest()"
    />
    <CommonButton
      size="xs"
      variant="ghost"
      :aria-label="t('tableBrowser.filters.applyOne')"
      :data-testid="`tableBrowser.filters.apply.${id}`"
      @click="controller.applyOne(id)"
    >
      <Play class="size-3" />
      {{ t('tableBrowser.filters.apply') }}
    </CommonButton>
    <CommonButton
      size="icon-xs"
      variant="ghost"
      :aria-label="t('tableBrowser.filters.remove')"
      :title="t('tableBrowser.filters.remove')"
      :data-testid="`tableBrowser.filters.remove.${id}`"
      @click="controller.updateDraft((draft) => void removeItem(draft, id))"
    >
      <X class="size-3" />
    </CommonButton>
  </div>
</template>
