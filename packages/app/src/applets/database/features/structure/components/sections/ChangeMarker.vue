<script setup lang="ts">
import { useT } from '#app/applets/database/features/structure/composables/context';
import type { RowState } from '#app/applets/database/features/structure/stores/staged';

// The non-colour marker of a pending change (spec 03 §9): a short word next to the tinted row.
defineProps<{ state: RowState; testId: string }>();
const t = useT();
</script>

<template>
  <span
    v-if="state !== 'unchanged'"
    class="rounded border px-1 text-[10px] font-semibold tracking-wide uppercase"
    :data-testid="testId"
    >{{ t(`structure.pending.marker.${state}`) }}</span
  >
</template>
