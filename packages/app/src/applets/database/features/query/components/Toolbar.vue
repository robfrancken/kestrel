<script setup lang="ts">
import {
  ListChecks,
  MessageSquareText,
  Play,
  Save,
  ShieldCheck,
  Sparkles,
  Square,
  Telescope,
  WandSparkles,
} from '@lucide/vue';
import {
  CommonBadge,
  CommonNativeSelect,
  CommonNativeSelectOption,
  CommonTooltipProvider,
} from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell, useShellInternal } from '#app/shell/use-shell';
import { switchDatabase } from '../composables/session';
import type { QueryTab } from '../composables/tab-controller';
import ToolbarButton from './ToolbarButton.vue';

defineOptions({ name: 'QueryToolbar' });

// The query toolbar (WP 2.3 item 2): actions, the session's database and schema, the safe-mode level and the
// transaction state. Ask AI and Explain with AI (WP 5.17) show only while the assistant's commands are enabled, so
// never while AI is off.
const props = defineProps<{ tab: QueryTab }>();
const { t } = useI18n();
const shell = useShell();
const commands = useShellInternal().commands;
const canAsk = computed(() => commands.enabled('ai.ask'));
const canExplain = computed(() => commands.enabled('ai.explainQuery'));

const run = (command: string): void =>
  void shell.commands.execute(command, { tabId: props.tab.id }).catch(() => undefined);

const session = computed(() => props.tab.session.value);
const running = computed(() => props.tab.running.value);
// UI clarity: why Run, Run all and Explain are disabled (a run is going), and why Cancel is (none is), or null.
const runBlocked = computed(() => (running.value ? t('query.toolbar.runBlocked') : null));
const cancelBlocked = computed(() => (running.value ? null : t('query.toolbar.cancelBlocked')));
const level = computed(() => shell.context.get('safety.level'));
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
const saveLabel = computed(() =>
  props.tab.payload().savedQueryId ? t('query.toolbar.saveUpdate') : t('query.toolbar.save'),
);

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
  <CommonTooltipProvider :delay-duration="400">
    <div
      class="border-line flex min-h-11 shrink-0 flex-wrap items-center gap-2 border-b px-3 py-1"
      role="toolbar"
      :aria-label="t('query.toolbar.label')"
      data-testid="query.toolbar"
    >
      <ToolbarButton
        :label="t('query.toolbar.run')"
        :hint="t('query.toolbar.runHint')"
        :icon="Play"
        command-id="query.run"
        show-label
        primary
        :disabled="runBlocked !== null"
        :disabled-reason="runBlocked"
        data-testid="query.toolbar.run"
        @click="run('query.run')"
      />
      <ToolbarButton
        :label="t('query.toolbar.runAll')"
        :hint="t('query.toolbar.runAllHint')"
        :icon="ListChecks"
        command-id="query.runAll"
        :disabled="runBlocked !== null"
        :disabled-reason="runBlocked"
        data-testid="query.toolbar.runAll"
        @click="run('query.runAll')"
      />
      <ToolbarButton
        :label="t('query.toolbar.cancel')"
        :icon="Square"
        command-id="query.cancel"
        :disabled="cancelBlocked !== null"
        :disabled-reason="cancelBlocked"
        data-testid="query.toolbar.cancel"
        @click="run('query.cancel')"
      />
      <ToolbarButton
        :label="t('query.toolbar.explain')"
        :hint="t('query.toolbar.explainHint')"
        :icon="Telescope"
        command-id="query.explainVisual"
        show-label
        :disabled="runBlocked !== null"
        :disabled-reason="runBlocked"
        data-testid="query.toolbar.explain"
        @click="run('query.explainVisual')"
      />
      <ToolbarButton
        v-if="canAsk"
        :label="t('query.toolbar.askAi')"
        :icon="Sparkles"
        command-id="ai.ask"
        show-label
        data-testid="query.toolbar.askAi"
        @click="run('ai.ask')"
      />
      <ToolbarButton
        v-if="canExplain"
        :label="t('query.toolbar.explainAi')"
        :icon="MessageSquareText"
        command-id="ai.explainQuery"
        data-testid="query.toolbar.explainAi"
        @click="run('ai.explainQuery')"
      />
      <ToolbarButton
        :label="t('query.toolbar.format')"
        :icon="WandSparkles"
        command-id="query.format"
        show-label
        data-testid="query.toolbar.format"
        @click="run('query.format')"
      />
      <ToolbarButton
        :label="saveLabel"
        :icon="Save"
        command-id="query.save"
        show-label
        data-testid="query.toolbar.save"
        @click="run('query.save')"
      />
      <ToolbarButton
        v-if="tab.payload().savedQueryId"
        :label="t('query.toolbar.saveAs')"
        :icon="Save"
        command-id="query.saveAs"
        show-label
        data-testid="query.toolbar.saveAs"
        @click="run('query.saveAs')"
      />

      <div class="ml-auto flex items-center gap-2 text-xs">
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
          <CommonNativeSelectOption v-for="s in schemas" :key="s" :value="s">{{
            s
          }}</CommonNativeSelectOption>
        </CommonNativeSelect>
        <CommonBadge
          variant="outline"
          class="gap-1"
          :data-level="level ?? undefined"
          data-testid="query.toolbar.safeMode"
        >
          <ShieldCheck aria-hidden="true" />
          {{
            level
              ? t('query.safeMode.badge', { level: t(`query.safeMode.${level}`) })
              : t('query.safeMode.unknown')
          }}
        </CommonBadge>
        <CommonBadge
          v-if="transactions"
          :variant="transaction === 'idle' ? 'outline' : transaction === 'failed' ? 'destructive' : 'default'"
          :data-state="transaction"
          data-testid="query.toolbar.transaction"
        >
          {{ t(`query.transaction.${transaction}`) }}
        </CommonBadge>
      </div>
    </div>
  </CommonTooltipProvider>
</template>
