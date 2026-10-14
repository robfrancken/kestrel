<script setup lang="ts">
import type { CellValue, FilterCondition } from '@suite/contracts';
import { CommonInput, CommonNativeSelect, CommonNativeSelectOption } from '@suite/ui-kit';
import { computed, nextTick, onMounted, shallowRef, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import {
  parseFilterValue,
  valueShape,
  valueText,
  type FilterColumn,
} from '#app/applets/database/features/table-browser/composables/operators';

// The value of one condition, with an input suited to the column kind and operator (WP 2.2 item 4): numbers keep
// their exact text, booleans and enums pick from a list, `in` takes a comma-separated list, `between` two values,
// and a raw condition its SQL. Enter applies. Text that doesn't parse for the kind marks the input invalid.
const props = defineProps<{ condition: FilterCondition; column: FilterColumn | null; focus: boolean }>();
const emit = defineEmits<{
  change: [value: CellValue | CellValue[] | null];
  raw: [sql: string];
  apply: [];
  focused: [];
}>();
const { t } = useI18n();

const shape = computed(() => valueShape(props.condition.operator));
const kind = computed(() => props.column?.kind ?? 'text');
const numeric = computed(() => ['number', 'bigint', 'decimal'].includes(kind.value));
const picks = computed<string[] | null>(() => {
  if (shape.value !== 'single') return null;
  if (kind.value === 'boolean') return ['true', 'false'];
  if (kind.value === 'enum' && props.column?.enumValues) return props.column.enumValues;
  return null;
});

const asTexts = (value: FilterCondition['value']): [string, string] => {
  if (Array.isArray(value)) {
    if (shape.value === 'range') return [valueText(value[0]), valueText(value[1])];
    return [value.map((v) => valueText(v)).join(', '), ''];
  }
  return [valueText(value ?? null), ''];
};
const first = shallowRef('');
const second = shallowRef('');
const invalid = shallowRef(false);
watch(
  () => [props.condition.value, props.condition.operator] as const,
  () => {
    // Keep what the user is typing (an invalid value, or "1.50" for 1.5) when it already stands for this value.
    const typed = parseFilterValue(
      shape.value === 'range' ? [first.value, second.value] : first.value,
      props.condition.operator,
      props.column ?? { kind: 'text' },
    );
    if (
      invalid.value ||
      ('value' in typed && JSON.stringify(typed.value) === JSON.stringify(props.condition.value))
    )
      return;
    [first.value, second.value] = asTexts(props.condition.value);
  },
  { immediate: true },
);

function update(): void {
  const text = shape.value === 'range' ? [first.value, second.value] : first.value;
  const parsed = parseFilterValue(text, props.condition.operator, props.column ?? { kind: 'text' });
  invalid.value = 'error' in parsed;
  if (!('error' in parsed)) emit('change', parsed.value);
}

const input = useTemplateRef<{ $el: HTMLElement }>('input');
function focusInput(): void {
  const el = input.value?.$el;
  if (el instanceof HTMLElement) {
    el.focus();
    emit('focused');
  }
}
onMounted(() => {
  if (props.focus) void nextTick(focusInput);
});
watch(
  () => props.focus,
  (focus) => focus && void nextTick(focusInput),
);

const testId = computed(() => `tableBrowser.filters.value.${props.condition.id}`);
</script>

<template>
  <CommonInput
    v-if="shape === 'raw'"
    ref="input"
    :model-value="condition.rawSql ?? ''"
    class="h-7 min-w-48 flex-1 font-mono"
    :placeholder="t('tableBrowser.filters.rawPlaceholder')"
    :aria-label="t('tableBrowser.filters.raw')"
    :data-testid="testId"
    @update:model-value="(v) => emit('raw', String(v))"
    @keydown.enter.prevent="emit('apply')"
  />
  <CommonNativeSelect
    v-else-if="picks"
    ref="input"
    :model-value="first"
    class="h-7 py-0 pr-8 pl-2 text-xs"
    :aria-label="t('tableBrowser.filters.value')"
    :data-testid="testId"
    @change="
      (e: Event) => {
        first = (e.target as HTMLSelectElement).value;
        update();
      }
    "
    @keydown.enter.prevent="emit('apply')"
  >
    <CommonNativeSelectOption value="">{{ t('tableBrowser.filters.pick') }}</CommonNativeSelectOption>
    <CommonNativeSelectOption v-for="pick in picks" :key="pick" :value="pick">{{
      pick
    }}</CommonNativeSelectOption>
  </CommonNativeSelect>
  <template v-else-if="shape !== 'none'">
    <CommonInput
      ref="input"
      :model-value="first"
      class="h-7 w-40"
      :inputmode="numeric ? 'decimal' : undefined"
      :aria-invalid="invalid || undefined"
      :placeholder="shape === 'list' ? t('tableBrowser.filters.listPlaceholder') : ''"
      :aria-label="shape === 'range' ? t('tableBrowser.filters.from') : t('tableBrowser.filters.value')"
      :data-testid="testId"
      @update:model-value="
        (v: string | number) => {
          first = String(v);
          update();
        }
      "
      @keydown.enter.prevent="emit('apply')"
    />
    <template v-if="shape === 'range'">
      <span class="text-muted-foreground text-xs">{{ t('tableBrowser.filters.and') }}</span>
      <CommonInput
        :model-value="second"
        class="h-7 w-40"
        :inputmode="numeric ? 'decimal' : undefined"
        :aria-invalid="invalid || undefined"
        :aria-label="t('tableBrowser.filters.to')"
        :data-testid="`${testId}.to`"
        @update:model-value="
          (v: string | number) => {
            second = String(v);
            update();
          }
        "
        @keydown.enter.prevent="emit('apply')"
      />
    </template>
  </template>
</template>
