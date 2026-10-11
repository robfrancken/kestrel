<script setup lang="ts">
import { CommonButton, CommonInput } from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

import { useShell } from '../../../../../../shell/use-shell';

// A path field with a Browse button (the platform's open dialog; without one, the path is typed).
const props = defineProps<{
  id: string;
  testId: string;
  modelValue: string | null;
  placeholder?: string;
  invalid?: boolean;
}>();
const emit = defineEmits<{ 'update:modelValue': [value: string | null] }>();
const { t } = useI18n();
const ctx = useShell();

async function browse(): Promise<void> {
  const picked = await ctx.platform.openFile({ title: t('connections.form.chooseFile') });
  const path = picked?.[0];
  if (path) emit('update:modelValue', path);
}
</script>

<template>
  <div class="flex gap-1.5">
    <CommonInput
      :id="props.id"
      class="flex-1"
      :model-value="modelValue ?? ''"
      :placeholder="placeholder"
      :aria-invalid="invalid || undefined"
      :data-testid="testId"
      @update:model-value="(v) => emit('update:modelValue', String(v) === '' ? null : String(v))"
    />
    <CommonButton type="button" variant="outline" :data-testid="`${testId}.browse`" @click="browse">{{
      t('connections.form.browse')
    }}</CommonButton>
  </div>
</template>
