<script setup lang="ts">
import {
  CommonButton,
  CommonCheckbox,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
  CommonInput,
  CommonKbd,
  CommonLabel,
  CommonNativeSelect,
  CommonNativeSelectOption,
  CommonTextarea,
} from '@suite/ui-kit';
import { computed, nextTick, ref, watch } from 'vue';

import type { ParamsPrompt } from '../prompt';
import { PARAM_TYPES, toParamValue, type ParamDraft, type ParamType, type ParamValueError } from '../values';

// The values dialog (WP 5.13, plan §2.3 and §2.11): one row per parameter, prefilled, with a type and NULL. Enter in
// a one-line value runs, Mod+Enter runs from anywhere, Escape cancels. It runs in the feature's own small app (see
// feature.ts), so the shell's translate function comes in as a prop.
const props = defineProps<{
  prompt: ParamsPrompt;
  t: (key: string, params?: Record<string, unknown>) => string;
}>();

const request = computed(() => props.prompt.pending.value);
const drafts = ref<Record<string, ParamDraft>>({});
const KEYS = /Mac/.test(navigator.platform) ? ['⌘', '↩'] : ['Ctrl', 'Enter'];

watch(
  request,
  (current) => {
    drafts.value = Object.fromEntries(
      (current?.fields ?? []).map((field) => [field.key, { ...field.draft }]),
    );
  },
  { immediate: true },
);

const errors = computed(() => {
  const out: Record<string, ParamValueError> = {};
  for (const [key, draft] of Object.entries(drafts.value)) {
    const result = toParamValue(draft);
    if ('error' in result) out[key] = result.error;
  }
  return out;
});
const valid = computed(() => Object.keys(errors.value).length === 0);
// UI clarity: why Run is disabled (the first value that doesn't parse), or null when it isn't.
const runBlocked = computed(() => {
  const field = request.value?.fields.find((f) => errors.value[f.key] !== undefined);
  return field ? props.t('query.params.runBlocked', { name: field.labels[0] }) : null;
});

/** Test ids and element ids take the key as it is: keys are letters, digits and `_` (QUERY_PARAM_KEY_PATTERN). */
const elementId = (part: string, key: string): string => `query-params-${part}-${key}`;

function draftOf(key: string): ParamDraft {
  return drafts.value[key] ?? { text: '', type: 'auto', isNull: false };
}
function patch(key: string, change: Partial<ParamDraft>): void {
  drafts.value = { ...drafts.value, [key]: { ...draftOf(key), ...change } };
}

function run(): void {
  if (!request.value || !valid.value) return;
  props.prompt.answer({ ...drafts.value });
}
function cancel(): void {
  if (request.value) props.prompt.answer(null);
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
    event.preventDefault();
    run();
  }
}
function onValueEnter(event: KeyboardEvent): void {
  if (event.metaKey || event.ctrlKey || event.isComposing) return;
  event.preventDefault();
  run();
}

/** Focus: the first row without a value, else the first value with its text selected. */
function focusFirst(event: Event): void {
  event.preventDefault();
  void nextTick(() => {
    const fields = request.value?.fields ?? [];
    const empty = fields.find((field) => !draftOf(field.key).isNull && draftOf(field.key).text === '');
    const target = empty ?? fields[0];
    if (!target) return;
    const input = document.getElementById(elementId('value', target.key));
    if (input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement) {
      input.focus();
      input.select();
    }
  });
}
</script>

<template>
  <CommonDialog :open="request !== null" @update:open="(open: boolean) => !open && cancel()">
    <CommonDialogContent
      v-if="request"
      class="max-h-[calc(100vh-2rem)] overflow-y-auto sm:max-w-2xl"
      data-testid="query.params.dialog"
      @open-auto-focus="focusFirst"
      @keydown="onKeydown"
    >
      <CommonDialogHeader>
        <CommonDialogTitle>{{ t('query.params.title') }}</CommonDialogTitle>
        <CommonDialogDescription>{{ t('query.params.description') }}</CommonDialogDescription>
      </CommonDialogHeader>
      <form class="grid gap-3" @submit.prevent="run">
        <div
          v-for="field in request.fields"
          :key="field.key"
          class="grid grid-cols-[minmax(6rem,auto)_1fr_auto_auto] items-start gap-2"
          :data-testid="`query.params.row.${field.key}`"
        >
          <CommonLabel
            :for="elementId('value', field.key)"
            class="mt-2 font-mono text-xs break-all"
            translate="no"
            >{{ field.labels.join(' · ') }}</CommonLabel
          >
          <div class="grid min-w-0 gap-1">
            <CommonTextarea
              v-if="draftOf(field.key).type === 'json'"
              :id="elementId('value', field.key)"
              :model-value="draftOf(field.key).text"
              :disabled="draftOf(field.key).isNull"
              :rows="3"
              class="font-mono text-xs"
              :aria-invalid="errors[field.key] !== undefined"
              :aria-describedby="errors[field.key] ? elementId('error', field.key) : undefined"
              :data-testid="`query.params.value.${field.key}`"
              @update:model-value="(text: string | number) => patch(field.key, { text: String(text) })"
            />
            <CommonInput
              v-else
              :id="elementId('value', field.key)"
              :model-value="draftOf(field.key).text"
              :disabled="draftOf(field.key).isNull"
              class="font-mono text-xs"
              autocomplete="off"
              spellcheck="false"
              :aria-invalid="errors[field.key] !== undefined"
              :aria-describedby="errors[field.key] ? elementId('error', field.key) : undefined"
              :data-testid="`query.params.value.${field.key}`"
              @update:model-value="(text: string | number) => patch(field.key, { text: String(text) })"
              @keydown.enter="onValueEnter"
            />
            <p
              v-if="errors[field.key]"
              :id="elementId('error', field.key)"
              class="text-destructive text-xs"
              :data-testid="`query.params.error.${field.key}`"
            >
              {{ t(`query.params.error.${errors[field.key]}`) }}
            </p>
          </div>
          <CommonNativeSelect
            :model-value="draftOf(field.key).type"
            :aria-label="t('query.params.type', { name: field.labels[0] })"
            :data-testid="`query.params.type.${field.key}`"
            @change="
              (event: Event) =>
                patch(field.key, { type: (event.target as HTMLSelectElement).value as ParamType })
            "
          >
            <CommonNativeSelectOption v-for="type in PARAM_TYPES" :key="type" :value="type">{{
              t(`query.params.types.${type}`)
            }}</CommonNativeSelectOption>
          </CommonNativeSelect>
          <div class="mt-2 flex items-center gap-1.5">
            <CommonCheckbox
              :id="elementId('null', field.key)"
              :model-value="draftOf(field.key).isNull"
              :data-testid="`query.params.null.${field.key}`"
              @update:model-value="(isNull) => patch(field.key, { isNull: isNull === true })"
            />
            <CommonLabel :for="elementId('null', field.key)" class="font-mono text-xs">{{
              t('query.params.null')
            }}</CommonLabel>
          </div>
        </div>
        <CommonDialogFooter>
          <p
            v-if="runBlocked"
            class="text-muted-foreground self-center text-xs sm:mr-auto"
            data-testid="query.params.disabledReason"
          >
            {{ runBlocked }}
          </p>
          <CommonButton type="button" variant="outline" data-testid="query.params.cancel" @click="cancel">{{
            t('query.params.cancel')
          }}</CommonButton>
          <CommonButton
            type="submit"
            :disabled="!valid"
            :disabled-reason="runBlocked"
            data-testid="query.params.run"
          >
            {{ t('query.params.run') }}
            <span class="ml-1 inline-flex gap-0.5" aria-hidden="true">
              <CommonKbd v-for="key in KEYS" :key="key">{{ key }}</CommonKbd>
            </span>
          </CommonButton>
        </CommonDialogFooter>
      </form>
    </CommonDialogContent>
  </CommonDialog>
</template>
