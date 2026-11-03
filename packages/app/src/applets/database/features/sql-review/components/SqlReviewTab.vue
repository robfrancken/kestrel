<script setup lang="ts">
import {
  CommonAlert,
  CommonAlertDescription,
  CommonAlertTitle,
  CommonBadge,
  CommonButton,
} from '@suite/ui-kit';
import { ClipboardCopy, SquareTerminal, TriangleAlert } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import EmptyState from '#app/shared/components/EmptyState.vue';
import SqlPreview from '#app/shared/components/SqlPreview.vue';
import { dialectOf } from '#app/shared/dialect';
import { useConnectionsStore } from '#app/shell/stores/connections';
import { useShell } from '#app/shell/use-shell';
import { reviewStatements } from '../composables/statements';
import type { SqlReviewPayload } from '../types';

// The SQL review tab (deploy Phase 2 plan §3.8): the banner that says where this SQL runs, each statement read-only
// with its flags, and Copy and Open as a query. There is no Run. The SQL is text in a read-only editor, never HTML.
const props = defineProps<{ tab: { id: string; payload: SqlReviewPayload } }>();
const { t } = useI18n();
const shell = useShell();
const connections = useConnectionsStore();

const payload = computed(() => props.tab.payload);
const connection = computed(() =>
  payload.value.connectionId === null ? null : connections.byId(payload.value.connectionId),
);
const dialect = computed(() => dialectOf(connection.value?.engine));
const statements = computed(() => reviewStatements(payload.value.sql, payload.value.flags, dialect.value));
const flagged = computed(() => statements.value.filter((s) => s.reasons.length > 0).length);
// UI clarity: why "Open as a query" is disabled, or null when it isn't.
const openBlocked = computed(() => {
  if (payload.value.connectionId === null) return t('sqlReview.openAsQueryOff');
  return shell.commands.exists('query.newTab') ? null : t('sqlReview.openAsQueryUnavailable');
});
const canOpen = computed(() => openBlocked.value === null);

async function copy(): Promise<void> {
  await shell.platform.clipboard.writeText(payload.value.sql);
  shell.toasts.show({ kind: 'success', title: t('sqlReview.copied') });
}

/** A new, unsaved query tab with the SQL on the environment's connection; nothing runs. */
async function openAsQuery(): Promise<void> {
  if (!canOpen.value) return;
  await shell.commands.execute('query.newTab', {
    sql: payload.value.sql,
    connectionId: payload.value.connectionId,
  });
}
</script>

<template>
  <div class="flex h-full min-h-0 flex-col gap-3 overflow-auto p-3" data-testid="sqlReview.tab">
    <header class="flex flex-wrap items-center gap-2">
      <h2 class="text-sm font-semibold">{{ t('sqlReview.tab.title') }}</h2>
      <span v-if="payload.context" class="text-muted-foreground text-sm" data-testid="sqlReview.context">
        {{ payload.context }}
      </span>
      <span class="text-muted-foreground text-sm" data-testid="sqlReview.summary">
        {{ t('sqlReview.summary', { count: statements.length, flagged }, statements.length) }}
      </span>
      <div class="ml-auto flex gap-2">
        <CommonButton variant="outline" data-testid="sqlReview.copy" @click="copy">
          <ClipboardCopy class="size-4" aria-hidden="true" />
          {{ t('sqlReview.copy') }}
        </CommonButton>
        <!-- A disabled button gets no pointer events: the wrapper carries the reason's tooltip. -->
        <span
          class="inline-flex"
          :title="openBlocked ?? undefined"
          :tabindex="openBlocked ? 0 : undefined"
          data-testid="sqlReview.openAsQuery.reason"
        >
          <CommonButton
            variant="outline"
            :disabled="!canOpen"
            data-testid="sqlReview.openAsQuery"
            @click="openAsQuery"
          >
            <SquareTerminal class="size-4" aria-hidden="true" />
            {{ t('sqlReview.openAsQuery') }}
          </CommonButton>
        </span>
      </div>
    </header>

    <CommonAlert data-testid="sqlReview.banner">
      <TriangleAlert class="size-4" aria-hidden="true" />
      <CommonAlertTitle>{{ t('sqlReview.banner.title') }}</CommonAlertTitle>
      <CommonAlertDescription>{{ t('sqlReview.banner.description') }}</CommonAlertDescription>
    </CommonAlert>

    <CommonAlert v-if="payload.connectionId === null" data-testid="sqlReview.noConnection">
      <CommonAlertDescription>{{ t('sqlReview.noConnection') }}</CommonAlertDescription>
    </CommonAlert>

    <EmptyState v-if="statements.length === 0" :title="t('sqlReview.empty')" />

    <ol v-else class="flex flex-col gap-3" :aria-label="t('sqlReview.statements')">
      <li
        v-for="statement in statements"
        :key="statement.index"
        class="flex flex-col gap-1"
        data-testid="sqlReview.statement"
        :data-flagged="statement.reasons.length > 0 ? 'true' : 'false'"
      >
        <div class="flex flex-wrap items-center gap-2 text-xs">
          <span class="text-muted-foreground">{{
            t('sqlReview.statement', { n: statement.index + 1 })
          }}</span>
          <CommonBadge
            v-for="reason in statement.reasons"
            :key="reason"
            variant="destructive"
            data-testid="sqlReview.flag"
          >
            {{ t(`sqlReview.reason.${reason}`) }}
          </CommonBadge>
        </div>
        <SqlPreview
          :sql="statement.text"
          :dialect="dialect"
          :label="t('sqlReview.statement', { n: statement.index + 1 })"
        />
      </li>
    </ol>
  </div>
</template>
