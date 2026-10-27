<script setup lang="ts">
import { ChevronRight } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { formatMs } from '../composables/format';
import type { LensGroup, LensQuery } from '#app/shared/lens';
import type { TargetChoice } from '../stores/targets';
import OriginChip from './OriginChip.vue';
import QueryActions from './QueryActions.vue';
import TimeBar from './TimeBar.vue';

// An N+1 group of the Queries tab (query-lens design §3.1 "List"): one collapsed row, `N+1 · posts · ×10 · 31 ms ·
// line 3`, that expands to its members (the view renders them under it). Its ⋯ menu acts on its first member.
const props = defineProps<{
  group: LensGroup;
  /** The group's first member. */
  first: LensQuery;
  maxMs: number;
  open: boolean;
  target: TargetChoice;
  runId: string;
}>();
const emit = defineEmits<{ toggle: [] }>();
const { t } = useI18n();

const id = computed(() => `code.queries.group.${props.group.id}`);
/** A `code://` origin's chip already names the scratchpad line. */
const inScratchpad = computed(() => props.group.origin?.file.startsWith('code://') === true);
</script>

<template>
  <li
    class="border-line-faint flex min-w-0 items-center gap-2 border-b px-3 py-1.5 text-xs"
    :data-testid="id"
  >
    <!-- A plain button: the row is the toggle, and its parts are text. -->
    <button
      type="button"
      class="hover:text-text focus-visible:ring-ring flex min-w-0 flex-1 items-center gap-1.5 rounded-sm text-left outline-none focus-visible:ring-2"
      :aria-expanded="open"
      :data-testid="`${id}.toggle`"
      @click="emit('toggle')"
    >
      <ChevronRight
        class="text-text-3 size-3.5 shrink-0 transition-transform duration-[var(--suite-motion-fast)]"
        :class="{ 'rotate-90': open }"
        aria-hidden="true"
      />
      <span class="bg-danger-soft text-danger shrink-0 rounded-sm px-1 font-medium">{{
        t('code.lens.badge.n1')
      }}</span>
      <span class="text-text min-w-0 truncate" :data-testid="`${id}.label`">{{
        t('code.lens.group', {
          table: group.table ?? t('code.lens.unknownTable'),
          n: group.members.length,
          time: formatMs(group.totalMs),
        })
      }}</span>
    </button>
    <TimeBar :ms="group.totalMs" :max-ms="maxMs" tone="group" />
    <span
      v-if="group.scratchpadLine !== null && !inScratchpad"
      class="text-text-3 shrink-0 tabular-nums"
      :data-testid="`${id}.line`"
      >{{ t('code.origin.line', { line: group.scratchpadLine }) }}</span
    >
    <OriginChip v-if="group.origin" :origin="group.origin" :target="target" :test-id="`${id}.origin`" />
    <QueryActions :run-id="runId" :query="first" :test-id="id" />
  </li>
</template>
