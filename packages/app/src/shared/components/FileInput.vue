<script setup lang="ts">
import { CommonButton, CommonInput } from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';

// A path field with a Browse button (the platform's open dialog; without one, the path is typed). `grant` tells main
// what the pick is for, and the core uses a saved path only for the use a dialog granted (ROB-121). `newFile` adds
// New…, the save dialog, for a file that does not exist yet.
const props = defineProps<{
  id: string;
  testId: string;
  modelValue: string | null;
  placeholder?: string;
  invalid?: boolean;
  grant?: 'database' | 'key';
  newFile?: boolean;
}>();
const emit = defineEmits<{ 'update:modelValue': [value: string | null]; created: [] }>();
const { t } = useI18n();
const ctx = useShell();

const title = (): string => t('shell.fileInput.chooseFile');

async function browse(): Promise<void> {
  const picked = await ctx.platform.openFile({
    title: title(),
    ...(props.grant ? { grant: props.grant } : {}),
  });
  const path = picked?.[0];
  if (path) emit('update:modelValue', path);
}

async function create(): Promise<void> {
  // Only a database file is created here; a key is never made by {brand}.
  const path = await ctx.platform.saveFile({
    title: title(),
    ...(props.grant === 'database' ? { grant: 'database' } : {}),
  });
  if (!path) return;
  emit('update:modelValue', path);
  emit('created');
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
      t('shell.fileInput.browse')
    }}</CommonButton>
    <CommonButton
      v-if="newFile"
      type="button"
      variant="outline"
      :data-testid="`${testId}.new`"
      @click="create"
      >{{ t('shell.fileInput.newFile') }}</CommonButton
    >
  </div>
</template>
