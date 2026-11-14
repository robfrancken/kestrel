<script setup lang="ts">
import type { DataTypeSpec } from '@suite/contracts';
import { CommonInput } from '@suite/ui-kit';
import { computed } from 'vue';

import { useT } from '../composables/context';
import { specFor, type TypeDraft } from '../composables/diff';
import PickSelect, { type PickGroup } from './PickSelect.vue';

// The type picker (WP 2.4 item 2): every type of schema.types, built-in and user-defined, then the inputs its
// parameters need (length, precision, precision and scale). Until the type is changed the database's own type text
// is kept, so an untouched column never looks altered.
const props = defineProps<{
  modelValue: TypeDraft;
  types: readonly DataTypeSpec[];
  testId: string;
  label: string;
  disabled?: boolean;
}>();
const emit = defineEmits<{ 'update:modelValue': [value: TypeDraft] }>();
const t = useT();

const builtIn = computed(() => props.types.filter((s) => !s.userDefined));
const userDefined = computed(() => props.types.filter((s) => s.userDefined));
const spec = computed(() => specFor(props.types, props.modelValue.base));
/** The select's value: the spec's own name, or the raw base type when no spec matches. */
const selected = computed(() => spec.value?.name ?? props.modelValue.base);
const params = computed(() => spec.value?.params ?? 'none');

const groups = computed<PickGroup[]>(() => [
  ...(spec.value
    ? []
    : [
        {
          label: t('structure.typePicker.current'),
          options: [
            {
              value: props.modelValue.base,
              label: props.modelValue.base || t('structure.typePicker.choose'),
            },
          ],
        },
      ]),
  {
    label: t('structure.typePicker.builtIn'),
    options: builtIn.value.map((s) => ({ value: s.name, label: s.name })),
  },
  ...(userDefined.value.length > 0
    ? [
        {
          label: t('structure.typePicker.userDefined'),
          testId: 'structure.typePicker.userDefined',
          options: userDefined.value.map((s) => ({ value: s.name, label: s.name })),
        },
      ]
    : []),
]);

function pick(name: string): void {
  const next = specFor(props.types, name);
  const kind = next?.params ?? 'none';
  emit('update:modelValue', {
    base: next?.name ?? name,
    length: kind === 'length' ? (props.modelValue.length ?? next?.defaultLength ?? null) : null,
    precision: kind === 'precision' || kind === 'precisionScale' ? props.modelValue.precision : null,
    scale: kind === 'precisionScale' ? props.modelValue.scale : null,
    raw: null,
  });
}

function setParam(key: 'length' | 'precision' | 'scale', value: string | number): void {
  const text = String(value).trim();
  const number = text === '' ? null : Number(text);
  emit('update:modelValue', {
    ...props.modelValue,
    base: spec.value?.name ?? props.modelValue.base,
    [key]: number === null || Number.isNaN(number) ? null : number,
    raw: null,
  });
}
</script>

<template>
  <div class="flex items-center gap-1" :data-testid="testId">
    <PickSelect
      :model-value="selected"
      :groups="groups"
      :label="label"
      :disabled="disabled"
      :test-id="`${testId}.base`"
      @update:model-value="pick"
    />
    <CommonInput
      v-if="params === 'length'"
      :disabled="disabled"
      :model-value="modelValue.length ?? ''"
      class="h-7 w-16 text-xs"
      inputmode="numeric"
      :aria-label="t('structure.typePicker.length')"
      :data-testid="`${testId}.length`"
      @update:model-value="(v) => setParam('length', v)"
    />
    <template v-if="params === 'precision' || params === 'precisionScale'">
      <CommonInput
        :disabled="disabled"
        :model-value="modelValue.precision ?? ''"
        class="h-7 w-14 text-xs"
        inputmode="numeric"
        :aria-label="t('structure.typePicker.precision')"
        :data-testid="`${testId}.precision`"
        @update:model-value="(v) => setParam('precision', v)"
      />
      <CommonInput
        v-if="params === 'precisionScale'"
        :disabled="disabled"
        :model-value="modelValue.scale ?? ''"
        class="h-7 w-14 text-xs"
        inputmode="numeric"
        :aria-label="t('structure.typePicker.scale')"
        :data-testid="`${testId}.scale`"
        @update:model-value="(v) => setParam('scale', v)"
      />
    </template>
  </div>
</template>
