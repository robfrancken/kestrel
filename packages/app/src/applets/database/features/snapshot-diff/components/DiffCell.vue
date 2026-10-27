<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import type { ShownCell } from '../composables/model';

// One value of the diff, as text only: NULL and [redacted] muted, a value the core cut at 1 KiB (its text ends in an
// ellipsis) with its whole size in the tooltip.
const props = defineProps<{ cell: ShownCell }>();
const { t } = useI18n();

const title = computed(() => {
  const { cell } = props;
  if (cell.kind === 'redacted') return t('snapshotDiff.redacted');
  if (cell.kind === 'cut') return `${cell.full}\n${t('snapshotDiff.cut', { size: cell.size ?? 0 })}`;
  return cell.full || undefined;
});
</script>

<template>
  <span
    class="font-mono text-xs whitespace-nowrap"
    :class="{ 'text-muted-foreground italic': cell.kind === 'null' || cell.kind === 'redacted' }"
    :data-cell="cell.kind"
    :title="title"
    >{{ cell.text }}</span
  >
</template>
