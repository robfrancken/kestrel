<script setup lang="ts">
import type { ExplainPlan } from '@suite/contracts';
import { useI18n } from 'vue-i18n';

// The engine's own plan text (WP 5.9 plan §2.5), as the driver kept it: JSON or text, at most EXPLAIN_RAW_MAX_BYTES.
// It is the database server's text, so it renders as text.
defineProps<{ plan: ExplainPlan }>();
const { t } = useI18n();
</script>

<template>
  <section class="flex min-h-0 flex-col" :aria-label="t('query.plan.raw.label', { format: plan.raw.format })">
    <pre
      tabindex="0"
      class="text-text focus-visible:ring-ring min-h-0 flex-1 overflow-auto p-3 font-mono text-xs whitespace-pre outline-none focus-visible:ring-1 focus-visible:ring-inset"
      data-testid="query.plan.raw"
      >{{ plan.raw.text }}</pre>
  </section>
</template>
