<script setup lang="ts">
import {
  CommonField,
  CommonFieldDescription,
  CommonFieldLabel,
  CommonInput,
  CommonTextarea,
} from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

// One text field of the Recipe tab, by its path in the `sites` section (`php`, `services.compose`, `branch.setup`, …):
// the label, a one-line input or one entry per line, a hint, and the contract's refusal in words (`error` is its i18n
// key), wired up for assistive technology. Values are monospace: they are versions, paths and commands.
const props = defineProps<{
  field: string;
  label: string;
  hint?: string;
  error?: string | undefined;
  placeholder?: string;
  lines?: boolean;
}>();
const value = defineModel<string>({ required: true });
const { t } = useI18n();

const id = computed(() => `sites-recipe-${props.field.replaceAll('.', '-')}`);
const notes = computed(() => ({
  hint: props.hint ? `${id.value}-hint` : null,
  error: props.error ? `${id.value}-error` : null,
}));
const attrs = computed(() => ({
  id: id.value,
  placeholder: props.placeholder,
  autocomplete: 'off',
  spellcheck: false,
  'aria-describedby': [notes.value.hint, notes.value.error].filter(Boolean).join(' ') || undefined,
  'aria-invalid': props.error ? true : undefined,
  'data-testid': `sites.recipe.${props.field}`,
}));
</script>

<template>
  <CommonField class="gap-1">
    <CommonFieldLabel :for="id" class="text-text-2 text-xs font-medium">{{ label }}</CommonFieldLabel>
    <CommonTextarea v-if="lines" v-model="value" size="form" v-bind="attrs" class="font-mono text-xs" />
    <CommonInput v-else v-model="value" size="form" v-bind="attrs" class="font-mono" />
    <CommonFieldDescription v-if="notes.hint" :id="notes.hint" class="text-text-3 text-xs">{{
      hint
    }}</CommonFieldDescription>
    <p
      v-if="notes.error"
      :id="notes.error"
      class="text-danger text-xs"
      :data-testid="`sites.recipe.${field}.error`"
    >
      {{ t(error ?? '') }}
    </p>
  </CommonField>
</template>
