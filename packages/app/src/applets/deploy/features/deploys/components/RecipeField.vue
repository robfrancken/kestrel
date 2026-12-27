<script setup lang="ts">
import { CommonInput, CommonLabel, CommonTextarea } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

// One text field of the Recipe form: its label, the input (a one-line field, a number, or a list as one entry per
// line), a short hint and the contract's refusal in words (`error` is its i18n key), wired up for assistive technology.
const props = defineProps<{
  field: string;
  label: string;
  hint?: string;
  error?: string | undefined;
  placeholder?: string;
  kind?: 'text' | 'number' | 'lines';
}>();
const value = defineModel<string>({ required: true });
const { t } = useI18n();
const id = computed(() => `deploy-recipe-${props.field.replaceAll('.', '-')}`);
const describedBy = computed(
  () =>
    [props.hint ? `${id.value}-hint` : '', props.error ? `${id.value}-error` : '']
      .filter(Boolean)
      .join(' ') || undefined,
);
const control = computed(() => ({
  id: id.value,
  placeholder: props.placeholder,
  'aria-describedby': describedBy.value,
  'aria-invalid': props.error ? true : undefined,
  'data-testid': `deploy.recipe.${props.field}`,
}));
</script>

<template>
  <div class="grid content-start gap-1">
    <CommonLabel :for="id" class="text-text-2 text-xs font-medium">{{ label }}</CommonLabel>
    <CommonTextarea
      v-if="kind === 'lines'"
      v-model="value"
      size="form"
      v-bind="control"
      class="font-mono text-xs"
    />
    <CommonInput
      v-else
      v-model="value"
      size="form"
      v-bind="control"
      :inputmode="kind === 'number' ? 'numeric' : undefined"
      class="font-mono"
      :class="kind === 'number' ? 'w-24 tabular-nums' : ''"
    />
    <p v-if="hint" :id="`${id}-hint`" class="text-text-3 text-xs">{{ hint }}</p>
    <p
      v-if="error"
      :id="`${id}-error`"
      class="text-danger text-xs"
      :data-testid="`deploy.recipe.${field}.error`"
    >
      {{ t(error) }}
    </p>
  </div>
</template>
