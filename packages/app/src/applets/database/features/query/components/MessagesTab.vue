<script setup lang="ts">
import { Ban, CircleCheck, CircleX, Clock, LoaderCircle, SkipForward } from '@lucide/vue';
import { CommonButton } from '@suite/ui-kit';
import { computed, type Component } from 'vue';
import { useI18n } from 'vue-i18n';

import ErrorBlock from '../../../../../shared/components/ErrorBlock.vue';
import { formatCount, formatDuration, snippet } from '../composables/display';
import type { MessageStatus, StatementMessage } from '../composables/run-events';
import type { QueryTab } from '../composables/tab-controller';

// The Messages sub-tab (WP 2.3 item 4): every statement of the run with its status, SQL, rows affected, duration,
// notices and errors, with "Jump to error".
const props = defineProps<{ tab: QueryTab }>();
const { t } = useI18n();
const messages = computed(() => props.tab.run.value?.messages ?? []);

const ICONS: Record<MessageStatus, Component> = {
  pending: Clock,
  running: LoaderCircle,
  ok: CircleCheck,
  error: CircleX,
  cancelled: Ban,
  skipped: SkipForward,
};
const tone: Record<MessageStatus, string> = {
  pending: 'text-muted-foreground',
  running: 'text-muted-foreground animate-spin motion-reduce:animate-none',
  ok: 'text-[var(--env-development)]',
  error: 'text-destructive',
  cancelled: 'text-muted-foreground',
  skipped: 'text-muted-foreground',
};

function details(m: StatementMessage): string[] {
  const parts: string[] = [];
  // A statement that opened a result returned its rows; only writes affect them (#73).
  const key = m.resultId !== null ? 'query.messages.rowsReturned' : 'query.messages.rowsAffected';
  if (m.rowsAffected !== null) parts.push(t(key, { n: formatCount(m.rowsAffected) }, m.rowsAffected));
  if (m.durationMs !== null && m.status !== 'skipped') parts.push(formatDuration(m.durationMs));
  return parts;
}
</script>

<template>
  <div class="h-full overflow-auto" data-testid="query.messages">
    <p
      v-if="messages.length === 0"
      class="text-muted-foreground p-3 text-sm"
      data-testid="query.messages.empty"
    >
      {{ t('query.messages.empty') }}
    </p>
    <ol class="divide-y">
      <li
        v-for="m in messages"
        :key="m.index"
        class="grid gap-1 px-3 py-2 text-sm"
        :data-status="m.status"
        :data-testid="`query.messages.row.${m.index}`"
      >
        <div class="flex items-center gap-2">
          <component
            :is="ICONS[m.status]"
            class="size-4 shrink-0"
            :class="tone[m.status]"
            aria-hidden="true"
          />
          <span class="text-xs font-medium">{{ t(`query.messages.status.${m.status}`) }}</span>
          <code class="min-w-0 flex-1 truncate font-mono text-xs">{{ snippet(m.sql) }}</code>
          <span class="text-muted-foreground shrink-0 text-xs tabular-nums">{{
            details(m).join(' · ')
          }}</span>
        </div>
        <ul v-if="m.notices.length > 0" class="text-muted-foreground ml-6 text-xs">
          <li v-for="(notice, i) in m.notices" :key="i" :data-testid="`query.messages.notice.${m.index}`">
            {{ notice }}
          </li>
        </ul>
        <div v-if="m.error" class="ml-6 grid gap-1">
          <ErrorBlock :error="m.error" />
          <CommonButton
            variant="outline"
            class="w-fit"
            :data-testid="`query.messages.jump.${m.index}`"
            @click="tab.jumpToMessage(m)"
          >
            {{ t('query.messages.jump') }}
          </CommonButton>
        </div>
      </li>
    </ol>
  </div>
</template>
