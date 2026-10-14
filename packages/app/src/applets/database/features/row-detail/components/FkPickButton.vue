<script setup lang="ts">
import type { CellValue, EditValue } from '@suite/contracts';
import { CommonButton, CommonPopover, CommonPopoverContent, CommonPopoverTrigger } from '@suite/ui-kit';
import { computed, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { cellText, foreignKeyLabels, ForeignKeyPicker } from '../../../../../shared/foreign-keys';
import type { ActiveRow, ForeignKeyLookup, ForeignKeyOption } from '../../../../../shell/types';

// Pick… on a foreign-key field (database 1.x §3.1, DATA-12): the picker in a popover. A pick fills every column of
// the key through `setValues` (one undo step); typed text goes back to the field like typing in it; Escape closes the
// popover and returns focus to the button.
const props = defineProps<{
  row: ActiveRow;
  lookup: ForeignKeyLookup;
  columnKey: string;
  value: CellValue;
}>();
const emit = defineEmits<{ text: [value: string] }>();
const { t } = useI18n();

const open = shallowRef(false);
const labels = computed(() => foreignKeyLabels(t, 'rowDetail.pick.picker'));
const allowNull = computed(() =>
  props.lookup.columns.every((key) => props.row.columns.find((c) => c.key === key)?.nullable !== false),
);
const testId = computed(() => `rowDetail.pick.${props.columnKey}`);

function pick(option: ForeignKeyOption | null): void {
  open.value = false;
  const values: Record<string, EditValue> = {};
  for (const key of props.lookup.columns) values[key] = option ? (option.values[key] ?? null) : null;
  if (props.row.setValues) props.row.setValues(values);
  else if (props.lookup.columns.length === 1)
    props.row.setValue?.(props.columnKey, values[props.columnKey] ?? null);
}

function text(value: string): void {
  open.value = false;
  emit('text', value);
}

/** The picker's list and Shown by menu float outside the popover: using them isn't an outside click. */
function onInteractOutside(event: Event): void {
  const target = event.target instanceof Element ? event.target : null;
  if (target?.closest('[data-testid="foreignKeys.picker.list"], [data-fk-picker-menu]'))
    event.preventDefault();
}
</script>

<template>
  <CommonPopover v-model:open="open">
    <CommonPopoverTrigger as-child>
      <CommonButton size="xs" variant="outline" :data-testid="testId">{{
        t('rowDetail.pick.button')
      }}</CommonButton>
    </CommonPopoverTrigger>
    <CommonPopoverContent
      align="end"
      class="w-80 p-2"
      :data-testid="`${testId}.popover`"
      @interact-outside="onInteractOutside"
    >
      <ForeignKeyPicker
        v-if="open"
        :lookup="lookup"
        :initial-text="value === null ? '' : cellText(value).full"
        :allow-null="allowNull"
        :labels="labels"
        variant="popover"
        @pick="(option) => pick(option)"
        @text="(value) => text(value)"
        @cancel="open = false"
      />
    </CommonPopoverContent>
  </CommonPopover>
</template>
