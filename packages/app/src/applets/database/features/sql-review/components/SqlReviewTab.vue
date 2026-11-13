<script setup lang="ts">
import {
  CommonBadge,
  CommonButton,
  CommonCard,
  CommonChip,
  CommonIconTile,
  CommonNotice,
  CommonPageHeader,
  CommonStatTile,
} from '@suite/ui-kit';
import { ClipboardCheck, ClipboardCopy, List, SquareTerminal, TriangleAlert } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import EmptyState from '#app/shared/components/EmptyState.vue';
import EnvironmentBadge from '#app/shared/components/EnvironmentBadge.vue';
import SqlPreview from '#app/shared/components/SqlPreview.vue';
import { dialectOf } from '#app/shared/dialect';
import { useConnectionsStore } from '#app/shell/stores/connections';
import { useShell } from '#app/shell/use-shell';
import { reviewStatements } from '../composables/statements';
import type { SqlReviewPayload } from '../types';

// The SQL review tab (deploy Phase 2 plan §3.8): the banner that says where this SQL runs, each statement read-only
// with its flags, and Copy and Open as a query. There is no Run. The SQL is text in a read-only editor, never HTML.
// UI-27 (board NebSqlReview): a page header (a tile, where it comes from as a chip, the environment), the blue
// "runs on deploy" strip, stat tiles for the statements and the flagged ones, and a numbered card per statement, a
// flagged one ringed red with its flags as badges.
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
  <div class="flex h-full min-h-0 flex-col gap-4 overflow-auto px-8 pt-7 pb-8" data-testid="sqlReview.tab">
    <CommonPageHeader :menu-label="t('sqlReview.tab.title')">
      <template #lead>
        <CommonIconTile :size="44" applet="database"><ClipboardCheck aria-hidden="true" /></CommonIconTile>
      </template>
      <template #title>{{ t('sqlReview.tab.title') }}</template>
      <template #status>
        <div class="flex flex-wrap items-center gap-2">
          <CommonChip v-if="payload.context" mono translate="no" data-testid="sqlReview.context">{{
            payload.context
          }}</CommonChip>
          <EnvironmentBadge
            v-if="connection"
            :environment="connection.environment"
            :color="connection.color"
          />
          <span class="sr-only" data-testid="sqlReview.summary">{{
            t('sqlReview.summary', { count: statements.length, flagged }, statements.length)
          }}</span>
        </div>
      </template>
      <template #actions>
        <CommonButton variant="outline" data-testid="sqlReview.copy" @click="copy">
          <ClipboardCopy aria-hidden="true" />
          {{ t('sqlReview.copy') }}
        </CommonButton>
        <CommonButton :disabled-reason="openBlocked" data-testid="sqlReview.openAsQuery" @click="openAsQuery">
          <SquareTerminal aria-hidden="true" />
          {{ t('sqlReview.openAsQuery') }}
        </CommonButton>
      </template>
    </CommonPageHeader>

    <CommonNotice tone="info" class="self-start" data-testid="sqlReview.banner">
      <span :title="t('sqlReview.banner.description')">{{ t('sqlReview.banner.title') }}</span>
      <span class="sr-only">{{ t('sqlReview.banner.description') }}</span>
    </CommonNotice>

    <CommonNotice v-if="payload.connectionId === null" tone="needsYou" data-testid="sqlReview.noConnection">
      {{ t('sqlReview.noConnection') }}
    </CommonNotice>

    <EmptyState v-if="statements.length === 0" :title="t('sqlReview.empty')" />

    <template v-else>
      <div class="grid grid-cols-2 gap-3">
        <CommonStatTile
          :value="statements.length"
          :label="t('sqlReview.stat.statements')"
          applet="database"
          data-testid="sqlReview.stat.statements"
        >
          <template #icon><List aria-hidden="true" /></template>
        </CommonStatTile>
        <CommonStatTile
          :value="flagged"
          :label="t('sqlReview.stat.flagged')"
          :tone="flagged > 0 ? 'danger' : 'neutral'"
          data-testid="sqlReview.stat.flagged"
        >
          <template #icon><TriangleAlert aria-hidden="true" /></template>
        </CommonStatTile>
      </div>
      <ol class="m-0 flex list-none flex-col gap-3 p-0" :aria-label="t('sqlReview.statements')">
        <li
          v-for="statement in statements"
          :key="statement.index"
          data-testid="sqlReview.statement"
          :data-flagged="statement.reasons.length > 0 ? 'true' : 'false'"
        >
          <CommonCard
            class="gap-3 px-4 py-4"
            :class="statement.reasons.length > 0 ? 'shadow-[0_0_0_1.5px_var(--danger)]' : ''"
          >
            <div class="flex flex-wrap items-center gap-2">
              <CommonChip mono :aria-label="t('sqlReview.statement', { n: statement.index + 1 })">{{
                statement.index + 1
              }}</CommonChip>
              <span class="flex-1" />
              <CommonBadge
                v-for="reason in statement.reasons"
                :key="reason"
                tone="danger"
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
          </CommonCard>
        </li>
      </ol>
    </template>
  </div>
</template>
