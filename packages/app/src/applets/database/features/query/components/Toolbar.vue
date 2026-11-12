<script setup lang="ts">
import { CommonBadge, CommonNativeSelect, CommonNativeSelectOption } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import { switchDatabase } from '../composables/session';
import type { QueryTab } from '../composables/tab-controller';

defineOptions({ name: 'QueryToolbar' });

// The query toolbar (WP 2.3 item 2), under the page header (UI-4b), which holds Run and the ··· menu: the session's
// database and schema, and the transaction state.
const props = defineProps<{ tab: QueryTab }>();
const { t } = useI18n();
const shell = useShell();

const session = computed(() => props.tab.session.value);
const transaction = computed(() => session.value?.transaction ?? 'idle');
// An engine without transactions (WP 5.5: ClickHouse) has no state to show.
const transactions = computed(() => shell.context.get('connection.capabilities')?.transactions !== false);
const databases = computed(() => {
  const list = props.tab.sessionHandle.databases.value;
  const current = session.value?.database;
  return current && !list.includes(current) ? [current, ...list] : list;
});
const schemas = computed(() => {
  const list = props.tab.sessionHandle.schemas.value;
  const current = session.value?.schema;
  return current && !list.includes(current) ? [current, ...list] : list;
});

function onDatabase(value: string): void {
  if (value !== session.value?.database)
    void switchDatabase(props.tab.sessionHandle, value, {
      toasts: shell.toasts,
      t: (key, params) => t(key, params ?? {}),
    });
}
function onSchema(value: string): void {
  if (value !== session.value?.schema)
    void props.tab.sessionHandle.configure({ schema: value }).catch(() => undefined);
}
</script>

<template>
  <div
    class="flex min-h-11 shrink-0 flex-wrap items-center gap-2 px-5 py-1 text-xs"
    role="toolbar"
    :aria-label="t('query.toolbar.label')"
    data-testid="query.toolbar"
  >
    <CommonNativeSelect
      class="h-[30px] py-0 text-xs"
      :model-value="session?.database ?? ''"
      :aria-label="t('query.toolbar.database')"
      data-testid="query.toolbar.database"
      @change="onDatabase(($event.target as HTMLSelectElement).value)"
    >
      <CommonNativeSelectOption v-for="db in databases" :key="db" :value="db">{{
        db
      }}</CommonNativeSelectOption>
    </CommonNativeSelect>
    <CommonNativeSelect
      v-if="schemas.length > 0"
      class="h-[30px] py-0 text-xs"
      :model-value="session?.schema ?? ''"
      :aria-label="t('query.toolbar.schema')"
      data-testid="query.toolbar.schema"
      @change="onSchema(($event.target as HTMLSelectElement).value)"
    >
      <CommonNativeSelectOption v-for="s in schemas" :key="s" :value="s">{{ s }}</CommonNativeSelectOption>
    </CommonNativeSelect>
    <CommonBadge
      v-if="transactions"
      :variant="transaction === 'idle' ? 'outline' : transaction === 'failed' ? 'destructive' : 'default'"
      :data-state="transaction"
      data-testid="query.toolbar.transaction"
    >
      {{ t(`query.transaction.${transaction}`) }}
    </CommonBadge>
  </div>
</template>
