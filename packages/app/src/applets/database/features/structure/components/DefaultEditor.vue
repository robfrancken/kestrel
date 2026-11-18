<script setup lang="ts">
import type { DefaultValue } from '@suite/contracts';
import { CommonInput } from '@suite/ui-kit';

import { useT } from '../composables/context';
import PickSelect from './PickSelect.vue';

// The default editor (WP 2.4 item 2, DefaultValue): none, NULL, a literal the core quotes, or an SQL expression.
const props = defineProps<{ modelValue: DefaultValue; testId: string; label: string; disabled?: boolean }>();
const emit = defineEmits<{ 'update:modelValue': [value: DefaultValue] }>();
const t = useT();

const KINDS = ['none', 'null', 'literal', 'expression'] as const;

const textOf = (value: DefaultValue): string =>
  value.kind === 'expression'
    ? value.sql
    : value.kind === 'literal'
      ? value.value === null
        ? ''
        : typeof value.value === 'string'
          ? value.value
          : JSON.stringify(value.value)
      : '';

function setKind(kind: string): void {
  const text = textOf(props.modelValue);
  if (kind === 'literal') emit('update:modelValue', { kind: 'literal', value: text });
  else if (kind === 'expression') emit('update:modelValue', { kind: 'expression', sql: text });
  else emit('update:modelValue', { kind: kind === 'null' ? 'null' : 'none' });
}

function setText(value: string | number): void {
  const text = String(value);
  if (props.modelValue.kind === 'expression') emit('update:modelValue', { kind: 'expression', sql: text });
  else emit('update:modelValue', { kind: 'literal', value: text });
}
</script>

<template>
  <div class="flex items-center gap-1" :data-testid="testId">
    <PickSelect
      :model-value="modelValue.kind"
      :options="KINDS.map((kind) => ({ value: kind, label: t(`structure.default.${kind}`) }))"
      :label="label"
      :disabled="disabled"
      :test-id="`${testId}.kind`"
      @update:model-value="setKind"
    />
    <CommonInput
      v-if="modelValue.kind === 'literal' || modelValue.kind === 'expression'"
      :disabled="disabled"
      :model-value="textOf(modelValue)"
      class="h-7 min-w-24 font-mono text-xs"
      :aria-label="t(`structure.default.${modelValue.kind}Value`)"
      :data-testid="`${testId}.value`"
      @update:model-value="setText"
    />
  </div>
</template>
