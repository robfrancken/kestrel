<script setup lang="ts">
import type { ExplainHighlight } from '@suite/contracts';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { formatCount } from '#app/applets/database/features/query/composables/display';

// A plan highlight as a status pill (WP 5.9 plan §2.5): warning tokens and words, never colour alone.
const props = defineProps<{
  highlight: ExplainHighlight;
  testid: string;
  /**
   * The pill sits on the plan tree's selected row. That row's surface under the warning tint can take the text below
   * 4.5:1 (Solarized dark: 4.31:1), so the pill's wrapper puts the page background under its tint, as on any other
   * row, where the theme check holds warning on warning-soft to 4.5:1. A wrapper with a background colour, not a
   * gradient layer, so contrast checkers can still measure it.
   */
  selectedRow?: boolean;
}>();
const { t } = useI18n();

const label = computed(() => {
  const { kind, ratio } = props.highlight;
  if (kind !== 'estimateMiss' || ratio === null || ratio <= 0) return t(`query.plan.highlight.${kind}`);
  // An estimate that missed either way: "×40" too many rows, or too few.
  return t('query.plan.highlight.estimateMiss', { factor: formatCount(ratio >= 1 ? ratio : 1 / ratio) });
});
</script>

<template>
  <span class="inline-flex shrink-0 rounded-sm" :class="{ 'bg-background': selectedRow }">
    <span
      class="bg-warning-soft text-warning rounded-sm px-1 text-[11px] leading-4 font-medium whitespace-nowrap"
      :data-testid="testid"
      >{{ label }}</span
    >
  </span>
</template>
