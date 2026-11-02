<script setup lang="ts">
import { CommonButton, CommonSpinner } from '@suite/ui-kit';
import { computed, inject, type Component } from 'vue';
import { useI18n } from 'vue-i18n';

import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import { STATUS_ICONS } from '#app/shared/icons';
import { SHELL_KEY } from '#app/shell/use-shell';
import { formatCount, formatDuration, snippet } from '../composables/display';
import type { MessageStatus, StatementMessage } from '../composables/run-events';
import type { QueryTab } from '../composables/tab-controller';

// The Messages sub-tab (WP 2.3 item 4): every statement of the run with its status, SQL, rows affected, duration,
// notices and errors, with "Jump to error", and "Fix with AI" while the assistant can fix errors (WP 5.17).
const props = defineProps<{ tab: QueryTab }>();
const { t } = useI18n();
// Outside the app (a component test) there is no shell, so no Fix with AI.
const shell = inject(SHELL_KEY, null);
const canFix = computed(() => shell?.commands.enabled('ai.fixError') ?? false);
const fix = (index: number): void =>
  void shell?.commands.execute('ai.fixError', { tabId: props.tab.id, index }).catch(() => undefined);
const messages = computed(() => props.tab.run.value?.messages ?? []);

const ICONS: Record<MessageStatus, Component> = STATUS_ICONS;
const tone: Record<MessageStatus, string> = {
  pending: 'text-muted-foreground',
  running: 'text-text-2',
  ok: 'text-success',
  error: 'text-danger',
  cancelled: 'text-muted-foreground',
  skipped: 'text-muted-foreground',
};

function details(m: StatementMessage): string[] {
  const parts: string[] = [];
  // A statement that opened a result returned its rows; only writes affect them (#73).
  const key = m.resultId !== null ? 'query.messages.rowsReturned' : 'query.messages.rowsAffected';
  if (m.rowsAffected !== null) parts.push(t(key, { n: formatCount(m.rowsAffected) }, m.rowsAffected));
  if (m.durationMs !== null && m.status !== 'skipped') parts.push(formatDuration(m.durationMs, t));
  return parts;
}
</script>

<template>
  <div class="h-full overflow-auto" data-testid="query.messages">
    <p v-if="messages.length === 0" class="text-text-2 p-3 text-sm" data-testid="query.messages.empty">
      {{ t('query.messages.empty') }}
    </p>
    <ol class="divide-line-faint divide-y">
      <li
        v-for="m in messages"
        :key="m.index"
        class="grid gap-1 px-3 py-2 text-sm"
        :data-status="m.status"
        :data-testid="`query.messages.row.${m.index}`"
      >
        <div class="flex items-center gap-2">
          <!-- The running statement's spinner turns, except under reduced motion (ruling R20). -->
          <CommonSpinner v-if="m.status === 'running'" class="size-4 shrink-0" aria-hidden="true" />
          <component
            :is="ICONS[m.status]"
            v-else
            class="size-4 shrink-0"
            :class="tone[m.status]"
            aria-hidden="true"
          />
          <span class="text-xs font-medium">{{ t(`query.messages.status.${m.status}`) }}</span>
          <code class="min-w-0 flex-1 truncate font-mono text-xs">{{ snippet(m.sql) }}</code>
          <span class="text-text-2 shrink-0 font-mono text-xs tabular-nums">{{
            details(m).join(' · ')
          }}</span>
        </div>
        <p
          v-if="m.paramsInlined"
          class="text-text-2 ml-6 text-xs"
          :data-testid="`query.messages.paramsInlined.${m.index}`"
        >
          {{ t('query.messages.paramsInlined') }}
        </p>
        <ul v-if="m.notices.length > 0" class="text-text-2 ml-6 text-xs">
          <li v-for="(notice, i) in m.notices" :key="i" :data-testid="`query.messages.notice.${m.index}`">
            {{ notice }}
          </li>
        </ul>
        <div v-if="m.error" class="ml-6 grid gap-1">
          <ErrorBlock :error="m.error" />
          <div class="flex flex-wrap gap-2">
            <CommonButton
              variant="outline"
              class="w-fit"
              :data-testid="`query.messages.jump.${m.index}`"
              @click="tab.jumpToMessage(m)"
            >
              {{ t('query.messages.jump') }}
            </CommonButton>
            <CommonButton
              v-if="canFix"
              variant="outline"
              class="w-fit"
              :data-testid="`query.messages.fixAi.${m.index}`"
              @click="fix(m.index)"
            >
              {{ t('query.messages.fixAi') }}
            </CommonButton>
          </div>
        </div>
      </li>
    </ol>
  </div>
</template>
