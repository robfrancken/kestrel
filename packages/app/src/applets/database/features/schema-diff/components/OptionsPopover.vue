<script setup lang="ts">
import { DIFF_OBJECT_KINDS, type DiffObjectKind, type DiffOptions } from '@suite/contracts';
import {
  CommonButton,
  CommonCheckbox,
  CommonLabel,
  CommonPopover,
  CommonPopoverContent,
  CommonPopoverTrigger,
  CommonSwitch,
} from '@suite/ui-kit';
import { SlidersHorizontal } from '@lucide/vue';
import { useI18n } from 'vue-i18n';

import { IGNORE_OPTIONS } from '../types';

// The compare options (WP 5.12 §2.7): what to ignore, and which kinds of object to compare. Grants are never
// compared yet (Q5), which the popover says.
const props = defineProps<{ options: DiffOptions }>();
const emit = defineEmits<{ update: [DiffOptions] }>();
const { t } = useI18n();

const setIgnore = (key: (typeof IGNORE_OPTIONS)[number], value: boolean) =>
  emit('update', { ...props.options, [key]: value });
const setKind = (kind: DiffObjectKind, on: boolean) =>
  emit('update', {
    ...props.options,
    kinds: DIFF_OBJECT_KINDS.filter((k) => (k === kind ? on : props.options.kinds.includes(k))),
  });
</script>

<template>
  <CommonPopover>
    <CommonPopoverTrigger as-child>
      <CommonButton variant="outline" size="sm" data-testid="schemaDiff.options">
        <SlidersHorizontal class="size-3.5" />{{ t('schemaDiff.toolbar.options') }}
      </CommonButton>
    </CommonPopoverTrigger>
    <CommonPopoverContent class="grid w-72 gap-3" data-testid="schemaDiff.options.content">
      <p class="text-sm font-medium">{{ t('schemaDiff.options.title') }}</p>
      <div class="grid gap-2">
        <div v-for="key in IGNORE_OPTIONS" :key="key" class="flex items-center justify-between gap-2">
          <CommonLabel :for="`schema-diff-${key}`" class="text-sm">{{
            t(`schemaDiff.options.${key}`)
          }}</CommonLabel>
          <CommonSwitch
            :id="`schema-diff-${key}`"
            :model-value="options[key]"
            :data-testid="`schemaDiff.options.${key}`"
            @update:model-value="(v: boolean) => setIgnore(key, v)"
          />
        </div>
      </div>
      <fieldset class="grid grid-cols-2 gap-1.5">
        <legend class="text-text-2 mb-1 text-xs">{{ t('schemaDiff.options.kinds') }}</legend>
        <div v-for="kind in DIFF_OBJECT_KINDS" :key="kind" class="flex items-center gap-1.5">
          <CommonCheckbox
            :id="`schema-diff-kind-${kind}`"
            :model-value="options.kinds.includes(kind)"
            :data-testid="`schemaDiff.options.kind.${kind}`"
            @update:model-value="(v) => setKind(kind, v === true)"
          />
          <CommonLabel :for="`schema-diff-kind-${kind}`" class="text-sm">{{
            t(`schemaDiff.kind.${kind}`)
          }}</CommonLabel>
        </div>
      </fieldset>
      <p class="text-text-2 text-xs">{{ t('schemaDiff.options.grants') }}</p>
    </CommonPopoverContent>
  </CommonPopover>
</template>
