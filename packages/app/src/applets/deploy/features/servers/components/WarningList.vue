<script setup lang="ts">
import { TriangleAlert } from '@lucide/vue';
import { useI18n } from 'vue-i18n';

// Warnings in words, each with its own test id: a change set's (`deploy.changes.warning`), a provisioning check's or
// plan's (`deploy.provision.warning`). `prefix` names each item's test id; `text` the locale key its words are under.
// `boxed` sets them apart in a tinted box, as Review changes and the provisioning plan do.
withDefaults(defineProps<{ warnings: readonly string[]; prefix: string; text: string; boxed?: boolean }>(), {
  boxed: true,
});
const { t } = useI18n();
</script>

<template>
  <ul
    v-if="warnings.length > 0"
    class="grid gap-1 text-xs"
    :class="boxed ? 'bg-warning-soft rounded-[var(--suite-radius-card)] px-3 py-2' : ''"
    :aria-label="t('deploy.changes.warnings')"
  >
    <li
      v-for="warning in warnings"
      :key="warning"
      class="text-text flex items-start gap-2"
      :data-testid="`${prefix}.${warning}`"
    >
      <TriangleAlert class="text-warning mt-px size-3.5 shrink-0" aria-hidden="true" />
      {{ t(`${text}.${warning}`) }}
    </li>
  </ul>
</template>
