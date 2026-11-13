<script setup lang="ts">
import type { ServerProcess } from '@suite/contracts';
import { CommonBadge, CommonButton, CommonCard, CommonIconTile } from '@suite/ui-kit';
import { Activity, Copy, ExternalLink, Gauge, Square, X } from '@lucide/vue';
import { computed, useTemplateRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { formatDateTime } from '#app/shared/dates';
import { visibleControls } from '#app/shared/controls';
import { formatDuration } from '../composables/format';
import type { RowAction } from '../composables/actions';

// The selected session's details (WP 5.10 plan §2.9): its whole statement, the actions, and the facts, with each
// blocker and each session it blocks a button that selects that row. Another session wrote all of it: text only,
// bidi and control characters shown as escapes, the statement in an isolated left-to-right block. Escape returns focus
// to the row. UI-27 (board NebActivity): a card with a tile in the state's tone, "Session N", its user and client and
// how long it has run as a badge; the statement on a soft block; who it blocks and waits on as amber badges that select
// that session; the facts; then the actions with their icons, End session in red.

const props = defineProps<{
  process: ServerProcess | null;
  /** The ids of the listed sessions this one blocks. */
  blocking: string[];
  why: (action: RowAction, process: ServerProcess) => string | null;
}>();
const emit = defineEmits<{
  action: [action: RowAction, process: ServerProcess];
  select: [id: string];
  back: [];
}>();
const { t } = useI18n();
const pane = useTemplateRef<HTMLElement>('pane');

const ACTIONS: {
  action: RowAction;
  label: string;
  icon: typeof Copy;
  help?: string;
  variant: 'outline' | 'destructive';
}[] = [
  { action: 'explain', label: 'serverActivity.action.explain', icon: Gauge, variant: 'outline' },
  { action: 'open', label: 'serverActivity.action.open', icon: ExternalLink, variant: 'outline' },
  { action: 'copy', label: 'serverActivity.action.copy', icon: Copy, variant: 'outline' },
  {
    action: 'cancelQuery',
    label: 'serverActivity.action.cancelQuery',
    icon: Square,
    help: 'serverActivity.action.cancelQueryHelp',
    variant: 'outline',
  },
  {
    action: 'endSession',
    label: 'serverActivity.action.endSessionOnServer',
    icon: X,
    variant: 'destructive',
  },
];
const TONE = {
  active: 'success',
  waiting: 'warning',
  idleInTransaction: 'neutral',
  idle: 'neutral',
  other: 'neutral',
} as const;

const shown = (text: string | null): string => (text === null ? '—' : visibleControls(text));

const facts = computed(() => {
  const p = props.process;
  if (!p) return [];
  return [
    { key: 'user', value: shown(p.user) },
    { key: 'database', value: shown(p.database) },
    { key: 'client', value: shown(p.clientAddress) },
    { key: 'application', value: shown(p.applicationName) },
    { key: 'started', value: p.backendStartedAt === null ? '—' : formatDateTime(p.backendStartedAt) },
    { key: 'since', value: p.durationMs === null ? '—' : formatDuration(p.durationMs, t) },
    { key: 'wait', value: shown(p.wait) },
  ];
});

/** Focuses the pane's first action (Enter on a row). */
function focus(): void {
  pane.value?.querySelector<HTMLElement>('[data-action]:not([disabled])')?.focus();
}
defineExpose({ focus });
</script>

<template>
  <section
    ref="pane"
    class="flex min-h-0 w-96 shrink-0 flex-col overflow-auto p-3"
    :aria-label="t('serverActivity.detail.label')"
    data-testid="serverActivity.detail"
    @keydown.escape.stop.prevent="emit('back')"
  >
    <p v-if="!process" class="text-text-2 text-sm" data-testid="serverActivity.detail.none">
      {{ t('serverActivity.detail.none') }}
    </p>
    <CommonCard v-else class="gap-3 px-4 py-4">
      <div class="flex items-start gap-3">
        <CommonIconTile :size="36" :tone="TONE[process.state]"
          ><Activity aria-hidden="true"
        /></CommonIconTile>
        <div class="flex min-w-0 flex-1 flex-col">
          <h3 class="m-0 text-sm font-semibold" translate="no">
            {{ t('serverActivity.detail.title', { id: shown(process.id) }) }}
          </h3>
          <span class="text-text-2 truncate text-xs" translate="no">{{
            [process.user, process.clientAddress]
              .filter((v) => v !== null)
              .map(shown)
              .join(' · ')
          }}</span>
        </div>
        <CommonBadge
          v-if="process.durationMs !== null"
          :tone="TONE[process.state]"
          :dot="false"
          class="font-mono"
          >{{ formatDuration(process.durationMs, t) }}</CommonBadge
        >
      </div>
      <div class="grid gap-1">
        <pre
          v-if="process.query !== null"
          dir="ltr"
          class="bg-neutral-soft m-0 max-h-64 overflow-auto rounded-[10px] p-3 font-mono text-xs whitespace-pre-wrap"
          style="unicode-bidi: isolate"
          :aria-label="t('serverActivity.detail.query')"
          data-testid="serverActivity.detail.query"
          >{{ visibleControls(process.query) }}</pre>
        <p v-else class="text-text-2 m-0 text-sm" data-testid="serverActivity.detail.noQuery">
          {{ t('serverActivity.detail.noQuery') }}
        </p>
        <p
          v-if="process.queryTruncated"
          class="text-text-2 m-0 text-xs"
          data-testid="serverActivity.detail.truncated"
        >
          {{ t('serverActivity.detail.truncated') }}
        </p>
      </div>
      <div v-if="blocking.length > 0 || process.blockedBy.length > 0" class="flex flex-wrap gap-1.5">
        <CommonButton
          v-for="id in blocking"
          :key="`blocks-${id}`"
          size="sm"
          variant="ghost"
          class="h-auto p-0 hover:bg-transparent"
          data-testid="serverActivity.detail.blocked"
          @click="emit('select', id)"
          ><CommonBadge tone="warning">{{
            t('serverActivity.detail.blocks', { id: shown(id) })
          }}</CommonBadge></CommonButton
        >
        <CommonButton
          v-for="id in process.blockedBy"
          :key="`waits-${id}`"
          size="sm"
          variant="ghost"
          class="h-auto p-0 hover:bg-transparent"
          data-testid="serverActivity.detail.blocker"
          @click="emit('select', id)"
          ><CommonBadge tone="warning">{{
            t('serverActivity.detail.waitsOn', { id: shown(id) })
          }}</CommonBadge></CommonButton
        >
      </div>
      <dl class="m-0 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
        <template v-for="fact in facts" :key="fact.key">
          <dt class="text-text-3">{{ t(`serverActivity.detail.${fact.key}`) }}</dt>
          <!-- The server's own values; how long it has run is the app's. -->
          <dd
            class="m-0 min-w-0 truncate"
            :translate="fact.key === 'since' ? undefined : 'no'"
            :data-testid="`serverActivity.detail.fact.${fact.key}`"
          >
            {{ fact.value }}
          </dd>
        </template>
      </dl>
      <div class="flex flex-wrap gap-1.5">
        <CommonButton
          v-for="entry in ACTIONS"
          :key="entry.action"
          size="sm"
          :variant="entry.variant"
          :disabled-reason="why(entry.action, process)"
          :title="why(entry.action, process) ? undefined : entry.help ? t(entry.help) : undefined"
          data-action
          :data-testid="`serverActivity.detail.${entry.action}`"
          @click="emit('action', entry.action, process)"
          ><component :is="entry.icon" aria-hidden="true" />{{ t(entry.label) }}</CommonButton
        >
      </div>
    </CommonCard>
  </section>
</template>
