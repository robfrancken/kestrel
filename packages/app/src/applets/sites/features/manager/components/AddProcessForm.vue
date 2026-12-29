<script setup lang="ts">
import { SiteCommandSchema } from '@suite/contracts';
import { CommonButton, CommonInput, CommonLabel, CommonSwitch } from '@suite/ui-kit';
import { computed, onMounted, shallowRef, useTemplateRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { parseArgv, processKeyProblem } from '../composables/recipe-form';

// Add a process (local sites design §4.3, §10.1): its name, its command as one line of tokens and whether it takes a
// port, checked against the contract's rules before it is added. The Recipe tab adds it to the form; Settings saves it
// as the user's own. Enter adds it, Escape cancels; it never submits the form around it.
const props = defineProps<{ testPrefix: 'sites.recipe' | 'sites.settings'; taken: readonly string[] }>();
const emit = defineEmits<{ add: [process: { key: string; argv: string[]; port: boolean }]; cancel: [] }>();
const { t } = useI18n();

const key = shallowRef('');
const run = shallowRef('');
const port = shallowRef(false);
const tried = shallowRef(false);
const root = useTemplateRef<HTMLElement>('root');
const id = computed(() => props.testPrefix.replace('.', '-'));

const keyError = computed(() => {
  const problem = processKeyProblem(key.value.trim(), props.taken);
  return problem === null ? null : t(`sites.process.keyProblem.${problem}`, { key: key.value.trim() });
});
const runError = computed(() => {
  const argv = parseArgv(run.value);
  if (argv === null) return t('sites.recipe.invalid.quote');
  return SiteCommandSchema.safeParse(argv).success ? null : t('sites.recipe.invalid.run');
});

// The name field takes the focus: the form opens from a button or from the unknown kind's empty state.
onMounted(() => root.value?.querySelector('input')?.focus());

function add(): void {
  tried.value = true;
  const argv = parseArgv(run.value);
  if (keyError.value !== null || runError.value !== null || argv === null) return;
  emit('add', { key: key.value.trim(), argv, port: port.value });
}

const control = (field: 'key' | 'run', error: string | null) => ({
  id: `${id.value}-new-${field}`,
  'aria-invalid': tried.value && error !== null ? true : undefined,
  'aria-describedby': tried.value && error !== null ? `${id.value}-new-${field}-error` : undefined,
  'data-testid': `${props.testPrefix}.newProcess.${field}`,
});
</script>

<template>
  <div
    ref="root"
    class="border-line grid gap-3 rounded-[var(--suite-radius-card)] border px-3 py-2.5"
    role="group"
    :aria-label="t('sites.process.addTitle')"
    :data-testid="`${testPrefix}.newProcess`"
    @keydown.esc.stop="emit('cancel')"
  >
    <div class="grid gap-3 sm:grid-cols-[10rem_minmax(0,1fr)]">
      <div class="grid content-start gap-1">
        <CommonLabel :for="`${id}-new-key`" class="text-text-2 text-xs font-medium">{{
          t('sites.process.key')
        }}</CommonLabel>
        <CommonInput
          v-model="key"
          size="form"
          v-bind="control('key', keyError)"
          maxlength="32"
          autocomplete="off"
          spellcheck="false"
          class="font-mono"
          @keydown.enter.prevent="add"
        />
        <p
          v-if="tried && keyError"
          :id="`${id}-new-key-error`"
          class="text-danger text-xs"
          :data-testid="`${testPrefix}.newProcess.key.error`"
        >
          {{ keyError }}
        </p>
      </div>
      <div class="grid content-start gap-1">
        <CommonLabel :for="`${id}-new-run`" class="text-text-2 text-xs font-medium">{{
          t('sites.process.run')
        }}</CommonLabel>
        <CommonInput
          v-model="run"
          size="form"
          v-bind="control('run', runError)"
          autocomplete="off"
          spellcheck="false"
          :placeholder="t('sites.process.runPlaceholder')"
          class="font-mono"
          @keydown.enter.prevent="add"
        />
        <p
          v-if="tried && runError"
          :id="`${id}-new-run-error`"
          class="text-danger text-xs"
          :data-testid="`${testPrefix}.newProcess.run.error`"
        >
          {{ runError }}
        </p>
      </div>
    </div>
    <div class="flex flex-wrap items-center gap-3">
      <label class="flex items-center gap-2 text-xs">
        <CommonSwitch v-model="port" :data-testid="`${testPrefix}.newProcess.port`" />
        {{ t('sites.process.takesPort') }}
      </label>
      <div class="ml-auto flex items-center gap-2">
        <CommonButton
          type="button"
          size="sm"
          variant="ghost"
          :data-testid="`${testPrefix}.newProcess.cancel`"
          @click="emit('cancel')"
          >{{ t('sites.process.cancel') }}</CommonButton
        >
        <CommonButton
          type="button"
          size="sm"
          variant="outline"
          :data-testid="`${testPrefix}.newProcess.add`"
          @click="add"
          >{{ t('sites.process.add') }}</CommonButton
        >
      </div>
    </div>
  </div>
</template>
