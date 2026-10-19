<script setup lang="ts">
import { ExternalLink } from '@lucide/vue';
import { CommonButton } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { formatMs } from '../composables/format';
import type { LensQuery } from '../lens';
import type { TargetChoice } from '../stores/targets';
import OriginChip from './OriginChip.vue';

// One query of the Queries tab (query-lens design §3.1 "Badges"): its SQL on one line (the full text on hover), its
// values in their own cell, a time bar scaled to the run's slowest query, its badges, its origin and its connection.
// SQL and values are shown as text, never as HTML.
const props = defineProps<{
  query: LensQuery;
  /** How many queries of this run share its shape. */
  shapeCount: number;
  maxMs: number;
  target: TargetChoice;
  /** Whether "Open in {applet.database}" is offered. */
  canOpen: boolean;
  /** Indented under its N+1 group. */
  member?: boolean;
}>();
const emit = defineEmits<{ open: [] }>();
const { t } = useI18n();

const event = computed(() => props.query.event);
const id = computed(() => `code.queries.${props.query.index}`);
const bar = computed(() => (props.maxMs > 0 ? Math.max(1, (event.value.timeMs / props.maxMs) * 100) : 0));
const rows = computed(() => {
  const write = props.query.write;
  if (!write) return null;
  return write.rows === null
    ? t('code.lens.badge.rowsUnknown')
    : t('code.lens.badge.rows', { n: write.rows }, write.rows);
});
</script>

<template>
  <li
    class="border-line-faint grid gap-1 border-b py-1.5 pr-3 last:border-b-0"
    :class="member ? 'pl-8' : 'pl-3'"
    :data-testid="id"
  >
    <div class="flex min-w-0 items-center gap-2">
      <code
        class="text-data text-text min-w-0 flex-1 truncate font-mono"
        :title="event.sql"
        :data-testid="`${id}.sql`"
        >{{ event.sql }}</code
      >
      <span class="flex shrink-0 items-center gap-1 text-xs">
        <span
          v-if="query.slow"
          class="bg-warning-soft text-warning rounded-sm px-1 font-medium"
          :data-testid="`${id}.badge.slow`"
          >{{ t('code.lens.badge.slow') }}</span
        >
        <span
          v-if="query.groupId !== null"
          class="bg-danger-soft text-danger rounded-sm px-1 font-medium"
          :data-testid="`${id}.badge.n1`"
          >{{ t('code.lens.badge.n1') }}</span
        >
        <span
          v-else-if="query.duplicateOf !== null"
          class="bg-surface-2 text-text-2 rounded-sm px-1"
          :data-testid="`${id}.badge.duplicate`"
          >{{
            query.exact
              ? t('code.lens.badge.duplicateExact', { k: shapeCount })
              : t('code.lens.badge.duplicate', { k: shapeCount })
          }}</span
        >
        <span
          v-if="query.write"
          class="bg-surface-2 text-text-2 rounded-sm px-1"
          :data-testid="`${id}.badge.write`"
          >{{ t('code.lens.badge.write', { operation: query.write.operation, rows }) }}</span
        >
      </span>
      <CommonButton
        v-if="canOpen"
        variant="ghost"
        size="xs"
        class="text-text-2 shrink-0"
        :data-testid="`${id}.open`"
        @click="emit('open')"
      >
        <ExternalLink class="size-3" aria-hidden="true" />
        {{ t('code.queries.open') }}
      </CommonButton>
    </div>
    <div class="text-text-3 flex min-w-0 items-center gap-x-3 text-xs tabular-nums">
      <span
        v-if="event.bindings.length > 0"
        class="min-w-0 truncate font-mono"
        :title="JSON.stringify(event.bindings)"
        :data-testid="`${id}.bindings`"
        >{{ t('code.queries.bindings', { values: JSON.stringify(event.bindings) }) }}</span
      >
      <span class="ml-auto flex shrink-0 items-center gap-1.5">
        <span class="bg-surface-2 relative h-1.5 w-16 overflow-hidden rounded-full" aria-hidden="true">
          <span
            class="absolute inset-y-0 left-0 rounded-full"
            :class="query.slow ? 'bg-warning' : 'bg-text-3'"
            :style="{ width: `${bar}%` }"
            :data-testid="`${id}.bar`"
          />
        </span>
        <span :data-testid="`${id}.time`">{{ formatMs(event.timeMs) }}</span>
      </span>
      <span class="shrink-0" :data-testid="`${id}.connection`">{{
        t('code.queries.connection', { name: event.connection })
      }}</span>
      <OriginChip v-if="event.origin" :origin="event.origin" :target="target" :test-id="`${id}.origin`" />
    </div>
  </li>
</template>
