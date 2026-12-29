<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { RESULT_ORDER, resultsLabel, type resultCounts } from '../composables/model';

// How far a checklist got, as one bar (UI design pass v2, boards AirSession and AirFinish): passed green, failed red,
// blocked amber, not applicable grey, then the rest to do, each part as wide as its count. An image to screen readers,
// named in words ("2 passed, 1 failed, 4 to go"). It keeps its 4px in the page's column: clipped to its rounded ends, a
// flex item may otherwise shrink to nothing on a long page.
const props = defineProps<{ counts: ReturnType<typeof resultCounts> }>();
const { t, locale } = useI18n();

const COLOUR = {
  pass: 'bg-success',
  fail: 'bg-danger',
  blocked: 'bg-warning',
  na: 'bg-text-3',
  left: 'bg-neutral-soft',
} as const;

const shown = computed(() => RESULT_ORDER.filter((key) => props.counts[key] > 0));
const label = computed(() => resultsLabel(props.counts, t, locale.value));
</script>

<template>
  <div
    role="img"
    :aria-label="label"
    class="bg-neutral-soft flex h-1 shrink-0 gap-0.5 overflow-hidden rounded-full"
  >
    <span
      v-for="key in shown"
      :key="key"
      class="h-full"
      :class="COLOUR[key]"
      :style="{ flexGrow: counts[key] }"
    />
  </div>
</template>
