<script setup lang="ts">
import { computed } from 'vue';

import { diffLines, type DiffLineKind } from '../composables/view';

// A change set's unified diff (deploy Phase 2 plan §2 choice 17): the core's text, one text node per line, never HTML,
// tinted by kind. Each line keeps its leading sign, which says the same as the tint for assistive technology.
const props = defineProps<{ diff: string; label: string }>();
const lines = computed(() => diffLines(props.diff));

const KIND: Readonly<Record<DiffLineKind, string>> = {
  header: 'text-text-3',
  hunk: 'bg-surface-3 text-text-3',
  add: 'bg-success-soft text-text',
  remove: 'bg-danger-soft text-text',
  context: 'text-text-2',
};
</script>

<template>
  <pre
    role="group"
    tabindex="0"
    class="bg-surface-2 focus-visible:ring-ring max-h-96 overflow-auto rounded-md py-1 font-mono text-[12px] leading-[18px] outline-none focus-visible:ring-2"
    :aria-label="label"
    data-testid="deploy.changes.diff"
  ><span class="inline-block min-w-full"><span
    v-for="(line, n) in lines"
    :key="n"
    class="block px-3"
    :class="KIND[line.kind]"
    :data-line="line.kind"
  >{{ line.text }}</span></span></pre>
</template>
