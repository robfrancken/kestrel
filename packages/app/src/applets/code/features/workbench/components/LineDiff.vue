<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { diffLines } from '../diff';

// A line diff (query-lens design §6.2 "Output and code"): removed lines, added lines and the lines both sides share,
// as text, with a sign and a colour for each.
const props = defineProps<{ before: string; after: string; testId: string }>();
const { t } = useI18n();
const lines = computed(() => diffLines(props.before, props.after));
const changed = computed(() => lines.value.some((line) => line.op !== 'same'));

const CLASS = {
  same: 'text-text-2',
  add: 'bg-success-soft text-success',
  del: 'bg-danger-soft text-danger',
} as const;
</script>

<template>
  <p v-if="!changed" class="text-text-3 text-xs" :data-testid="`${testId}.same`">
    {{ t('code.diff.noChange') }}
  </p>
  <pre
    v-else
    class="text-data border-line-faint overflow-x-auto rounded-sm border font-mono"
    :data-testid="testId"
  ><span
      v-for="(line, index) in lines"
      :key="index"
      class="block px-2 whitespace-pre"
      :class="CLASS[line.op]"
      :data-op="line.op"
    ><span aria-hidden="true">{{ line.op === 'same' ? ' ' : t(`code.diff.sign.${line.op}`) }} </span><span v-if="line.op !== 'same'" class="sr-only">{{
      t(`code.diff.line.${line.op}`)
    }}</span>{{ line.text }}</span></pre>
</template>
