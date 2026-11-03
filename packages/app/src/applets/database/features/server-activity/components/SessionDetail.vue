<script setup lang="ts">
import type { ServerProcess } from '@suite/contracts';
import { CommonButton } from '@suite/ui-kit';
import { computed, useTemplateRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { formatDateTime } from '#app/shared/dates';
import { visibleControls } from '#app/shared/controls';
import { formatDuration } from '../composables/format';
import type { RowAction } from '../composables/actions';

// The selected session's details (WP 5.10 plan §2.9): its whole statement, the actions, and the facts, with each
// blocker and each session it blocks a button that selects that row. Another session wrote all of it: text only,
// bidi and control characters shown as escapes, the statement in an isolated left-to-right block. Escape returns focus
// to the row.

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

const ACTIONS: { action: RowAction; label: string; help?: string; destructive?: boolean }[] = [
  { action: 'copy', label: 'serverActivity.action.copy' },
  { action: 'open', label: 'serverActivity.action.open' },
  { action: 'explain', label: 'serverActivity.action.explain' },
  {
    action: 'cancelQuery',
    label: 'serverActivity.action.cancelQuery',
    help: 'serverActivity.action.cancelQueryHelp',
    destructive: true,
  },
  { action: 'endSession', label: 'serverActivity.action.endSessionOnServer', destructive: true },
];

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
  pane.value?.querySelector<HTMLElement>('button:not([disabled])')?.focus();
}
defineExpose({ focus });
</script>

<template>
  <section
    ref="pane"
    class="border-line flex min-h-0 w-96 shrink-0 flex-col gap-3 overflow-auto border-l p-3"
    :aria-label="t('serverActivity.detail.label')"
    data-testid="serverActivity.detail"
    @keydown.escape.stop.prevent="emit('back')"
  >
    <p v-if="!process" class="text-text-2 text-sm" data-testid="serverActivity.detail.none">
      {{ t('serverActivity.detail.none') }}
    </p>
    <template v-else>
      <div class="flex flex-wrap gap-1.5">
        <!-- A disabled button gets no pointer events: the wrapper carries the reason's tooltip. -->
        <span
          v-for="entry in ACTIONS"
          :key="entry.action"
          class="inline-flex"
          :title="why(entry.action, process) ?? undefined"
          :tabindex="why(entry.action, process) !== null ? 0 : undefined"
          :data-testid="`serverActivity.detail.${entry.action}.reason`"
        >
          <CommonButton
            size="sm"
            :variant="entry.destructive ? 'outline' : 'secondary'"
            :disabled="why(entry.action, process) !== null"
            :title="entry.help ? t(entry.help) : undefined"
            :data-testid="`serverActivity.detail.${entry.action}`"
            @click="emit('action', entry.action, process)"
            >{{ t(entry.label) }}</CommonButton
          >
        </span>
      </div>
      <div class="grid gap-1">
        <h3 class="text-text-3 text-xs">{{ t('serverActivity.detail.query') }}</h3>
        <pre
          v-if="process.query !== null"
          dir="ltr"
          class="bg-surface-1 border-line max-h-64 overflow-auto rounded-md border p-2 font-mono text-xs whitespace-pre-wrap"
          style="unicode-bidi: isolate"
          data-testid="serverActivity.detail.query"
          >{{ visibleControls(process.query) }}</pre>
        <p v-else class="text-text-2 text-sm" data-testid="serverActivity.detail.noQuery">
          {{ t('serverActivity.detail.noQuery') }}
        </p>
        <p
          v-if="process.queryTruncated"
          class="text-text-2 text-xs"
          data-testid="serverActivity.detail.truncated"
        >
          {{ t('serverActivity.detail.truncated') }}
        </p>
      </div>
      <dl class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
        <template v-for="fact in facts" :key="fact.key">
          <dt class="text-text-3">{{ t(`serverActivity.detail.${fact.key}`) }}</dt>
          <!-- The server's own values; how long it has run is the app's. -->
          <dd
            class="min-w-0 truncate"
            :translate="fact.key === 'since' ? undefined : 'no'"
            :data-testid="`serverActivity.detail.fact.${fact.key}`"
          >
            {{ fact.value }}
          </dd>
        </template>
        <dt class="text-text-3">{{ t('serverActivity.detail.blockedBy') }}</dt>
        <dd class="flex flex-wrap gap-1">
          <template v-if="process.blockedBy.length === 0">{{ t('serverActivity.none') }}</template>
          <CommonButton
            v-for="id in process.blockedBy"
            :key="id"
            size="sm"
            variant="ghost"
            class="h-6 px-1.5 font-mono"
            data-testid="serverActivity.detail.blocker"
            @click="emit('select', id)"
            >{{ shown(id) }}</CommonButton
          >
        </dd>
        <dt class="text-text-3">{{ t('serverActivity.detail.blocking') }}</dt>
        <dd class="flex flex-wrap gap-1">
          <template v-if="blocking.length === 0">{{ t('serverActivity.none') }}</template>
          <CommonButton
            v-for="id in blocking"
            :key="id"
            size="sm"
            variant="ghost"
            class="h-6 px-1.5 font-mono"
            data-testid="serverActivity.detail.blocked"
            @click="emit('select', id)"
            >{{ shown(id) }}</CommonButton
          >
        </dd>
      </dl>
    </template>
  </section>
</template>
