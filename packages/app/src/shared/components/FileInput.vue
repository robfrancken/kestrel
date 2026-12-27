<script setup lang="ts">
import { CommonButton, CommonInput } from '@suite/ui-kit';
import { nextTick, onMounted, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';

// A path field with a Browse button (the platform's open dialog; without one, the path is typed). `grant` tells main
// what the pick is for, and the core uses a saved path only for the use a dialog granted (ROB-121). `newFile` adds
// New…, the save dialog, for a file that does not exist yet. `endInView` keeps the end of a long path, its file name,
// in view while the field isn't being edited, with the whole path as its title (hunt 5, design call 8). `size` "form"
// is the kit's field for a real form, and its buttons then stretch to the field's height (the polish pass).
const props = defineProps<{
  id: string;
  testId: string;
  modelValue: string | null;
  placeholder?: string;
  invalid?: boolean;
  grant?: 'database' | 'key';
  newFile?: boolean;
  endInView?: boolean;
  size?: 'default' | 'form';
}>();
const emit = defineEmits<{ 'update:modelValue': [value: string | null]; created: [] }>();
const { t } = useI18n();
const ctx = useShell();

const title = (): string => t('shell.fileInput.chooseFile');

const root = useTemplateRef<HTMLElement>('root');
function showEnd(): void {
  const input = root.value?.querySelector('input');
  if (!props.endInView || !input || document.activeElement === input) return;
  input.scrollLeft = input.scrollWidth;
}
/** Chromium puts a field's text back at its start once it has lost focus, after the blur event. */
const showEndAfterBlur = (): void => void setTimeout(showEnd, 0);
onMounted(showEnd);
watch(
  () => props.modelValue,
  () => void nextTick(showEnd),
);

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
  <div ref="root" class="flex gap-1.5">
    <CommonInput
      :id="props.id"
      :size="size"
      class="flex-1"
      :model-value="modelValue ?? ''"
      :placeholder="placeholder"
      :title="endInView && modelValue ? modelValue : undefined"
      :aria-invalid="invalid || undefined"
      :data-testid="testId"
      @update:model-value="(v) => emit('update:modelValue', String(v) === '' ? null : String(v))"
      @blur="showEndAfterBlur"
    />
    <CommonButton
      type="button"
      variant="outline"
      :class="size === 'form' && 'h-auto'"
      :data-testid="`${testId}.browse`"
      @click="browse"
      >{{ t('shell.fileInput.browse') }}</CommonButton
    >
    <CommonButton
      v-if="newFile"
      type="button"
      variant="outline"
      :class="size === 'form' && 'h-auto'"
      :data-testid="`${testId}.new`"
      @click="create"
      >{{ t('shell.fileInput.newFile') }}</CommonButton
    >
  </div>
</template>
