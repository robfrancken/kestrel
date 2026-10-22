<script setup lang="ts">
import type { ExplainHighlight } from '@suite/contracts';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { formatCount } from '#app/applets/database/features/query/composables/display';

// A plan highlight as a status pill (WP 5.9 plan §2.5): warning tokens and words, never colour alone.
const props = defineProps<{ highlight: ExplainHighlight; testid: string }>();
const { t } = useI18n();

const label = computed(() => {
  const { kind, ratio } = props.highlight;
  if (kind !== 'estimateMiss' || ratio === null || ratio <= 0) return t(`query.plan.highlight.${kind}`);
  // An estimate that missed either way: "×40" too many rows, or too few.
  return t('query.plan.highlight.estimateMiss', { factor: formatCount(ratio >= 1 ? ratio : 1 / ratio) });
});
</script>

<template>
  <span
    class="bg-warning-soft text-warning shrink-0 rounded-sm px-1 text-[11px] leading-4 font-medium whitespace-nowrap"
    :data-testid="testid"
    >{{ label }}</span
  >
</template>
