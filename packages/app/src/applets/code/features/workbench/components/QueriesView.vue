<script setup lang="ts">
import { ExternalLink } from '@lucide/vue';
import { CommonButton } from '@suite/ui-kit';
import { shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import { formatMs } from '../composables/format';
import { targetKey } from '../composables/target';
import type { QueryEvent } from '../stores/runs';
import type { TargetChoice } from '../stores/targets';

// The queries Laravel ran (run-code design §6 "Output"): SQL, bindings, time and connection. "Open in" the database
// applet shows only when the run's environment links a database connection and that applet's query tabs are there;
// it opens the SQL with its placeholders in a new query tab on that connection.
const NEW_TAB = 'query.newTab';
const props = defineProps<{ queries: readonly QueryEvent[]; target: TargetChoice }>();
const { t } = useI18n();
const shell = useShell();
const connectionId = shallowRef<string | null>(null);

watch(
  () => targetKey(props.target),
  async () => {
    connectionId.value = null;
    const target = props.target;
    if (target.kind !== 'environment' || !shell.commands.exists(NEW_TAB)) return;
    const asked = targetKey(target);
    const resolved = await shell.core.projects
      .resolve({ projectId: target.projectId, environmentKey: target.environmentKey })
      .catch(() => null);
    if (asked !== targetKey(props.target)) return;
    connectionId.value =
      resolved?.links.find((link) => link.applet === 'database' && link.kind === 'connection')?.targetId ??
      null;
  },
  { immediate: true },
);

function open(query: QueryEvent): void {
  if (connectionId.value === null) return;
  void shell.commands
    .execute(NEW_TAB, { sql: query.sql, connectionId: connectionId.value })
    .catch(() => undefined);
}
</script>

<template>
  <p v-if="queries.length === 0" class="text-text-3 p-3 text-xs" data-testid="code.queries.empty">
    {{ t('code.queries.empty') }}
  </p>
  <ol v-else class="grid">
    <li
      v-for="(query, index) in queries"
      :key="index"
      class="border-line-faint grid gap-1 border-b px-3 py-2 last:border-b-0"
      :data-testid="`code.queries.${index}`"
    >
      <div class="flex items-start gap-2">
        <code
          class="text-data text-text min-w-0 flex-1 font-mono break-words"
          :data-testid="`code.queries.${index}.sql`"
          >{{ query.sql }}</code
        >
        <CommonButton
          v-if="connectionId !== null"
          variant="ghost"
          size="xs"
          class="text-text-2 shrink-0"
          :data-testid="`code.queries.${index}.open`"
          @click="open(query)"
        >
          <ExternalLink class="size-3" aria-hidden="true" />
          {{ t('code.queries.open') }}
        </CommonButton>
      </div>
      <div class="text-text-3 flex flex-wrap gap-x-3 text-xs tabular-nums">
        <span
          v-if="query.bindings.length > 0"
          class="font-mono"
          :data-testid="`code.queries.${index}.bindings`"
          >{{ t('code.queries.bindings', { values: JSON.stringify(query.bindings) }) }}</span
        >
        <span :data-testid="`code.queries.${index}.time`">{{ formatMs(query.timeMs) }}</span>
        <span :data-testid="`code.queries.${index}.connection`">{{
          t('code.queries.connection', { name: query.connection })
        }}</span>
      </div>
    </li>
  </ol>
</template>
