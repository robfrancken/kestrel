<script setup lang="ts">
import {
  CommonButton,
  CommonDropdownMenuItem,
  CommonDropdownMenuSeparator,
  CommonMetaLine,
  CommonPageHeader,
} from '@suite/ui-kit';
import { Play } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import ShortcutHint from '#app/shared/components/ShortcutHint.vue';
import { useConnectionsStore } from '#app/shell/stores/connections';
import { useShell, useShellInternal } from '#app/shell/use-shell';
import type { QueryTab } from '../composables/tab-controller';

// The query tab's header (UI-4b; UI-21, board NebQuery; calm-UI pass 2026-12-29): the tab's name over one quiet line,
// the connection it runs on and what the safe mode asks first, in a few words (the whole sentence in its tooltip).
// Save, then "Run ⌘↵" as the main button, with Cancel beside them while a run goes; Run all, Explain, the AI actions,
// Format and Save as in the ··· menu. Ask AI and Explain with AI (WP 5.17) show only while the assistant's commands
// are enabled, so never while AI is off.
const props = defineProps<{ tab: QueryTab; title: string; titleIsName: boolean }>();
const { t } = useI18n();
const shell = useShell();
const commands = useShellInternal().commands;
const connections = useConnectionsStore();
const canAsk = computed(() => commands.enabled('ai.ask'));
const canExplain = computed(() => commands.enabled('ai.explainQuery'));

const run = (command: string): void =>
  void shell.commands.execute(command, { tabId: props.tab.id }).catch(() => undefined);

const running = computed(() => props.tab.running.value);
// UI clarity: why Run, Run all and Explain are disabled (a run is going), or null.
const runBlocked = computed(() => (running.value ? t('query.toolbar.runBlocked') : null));
const level = computed(() => shell.context.get('safety.level'));
const connection = computed(() => connections.byId(props.tab.connectionId));
const database = computed(() => connection.value?.name ?? '');
const saveLabel = computed(() =>
  props.tab.payload().savedQueryId ? t('query.toolbar.saveUpdate') : t('query.toolbar.save'),
);
</script>

<template>
  <CommonPageHeader
    :menu-label="t('query.header.menu')"
    size="tab"
    class="px-8 pt-6 pb-3 [@media(max-height:640px)]:pt-3 [@media(max-height:640px)]:pb-2"
    data-testid="query.header"
  >
    <template #title>
      <span :translate="titleIsName ? 'no' : undefined" data-testid="query.header.title">{{ title }}</span>
    </template>
    <template #status>
      <!-- Calm-UI pass: its facts in words; the environment is in the title bar and the status bar. -->
      <CommonMetaLine class="[@media(max-height:640px)]:hidden" data-testid="query.header.status">
        <span
          translate="no"
          :title="t('query.header.runsOn', { database })"
          data-testid="query.header.database"
          >{{ database }}</span
        >
        <span
          v-if="level"
          :title="t(`query.header.safety.${level}`)"
          :data-level="level"
          data-testid="query.toolbar.safeMode"
          >{{ t(`query.header.safetyShort.${level}`) }}</span
        >
      </CommonMetaLine>
    </template>
    <template #actions>
      <CommonButton
        v-if="running"
        variant="secondary"
        data-testid="query.toolbar.cancel"
        @click="run('query.cancel')"
      >
        {{ t('query.toolbar.cancel') }}
      </CommonButton>
      <CommonButton variant="outline" data-testid="query.toolbar.save" @click="run('query.save')">
        {{ saveLabel }}
      </CommonButton>
      <CommonButton
        :disabled-reason="runBlocked"
        :title="runBlocked ? undefined : t('query.toolbar.runHint')"
        data-testid="query.toolbar.run"
        @click="run('query.run')"
      >
        <Play aria-hidden="true" />
        {{ t('query.toolbar.run') }}
        <ShortcutHint command-id="query.run" class="ml-1" aria-hidden="true" />
      </CommonButton>
    </template>
    <template #menu>
      <CommonDropdownMenuItem
        :disabled="running"
        data-testid="query.toolbar.runAll"
        @select="run('query.runAll')"
      >
        {{ t('query.toolbar.runAll') }}
        <ShortcutHint command-id="query.runAll" class="ml-auto" aria-hidden="true" />
      </CommonDropdownMenuItem>
      <CommonDropdownMenuItem
        :disabled="running"
        data-testid="query.toolbar.explain"
        @select="run('query.explainVisual')"
      >
        {{ t('query.toolbar.explain') }}
        <ShortcutHint command-id="query.explainVisual" class="ml-auto" aria-hidden="true" />
      </CommonDropdownMenuItem>
      <CommonDropdownMenuItem v-if="canAsk" data-testid="query.toolbar.askAi" @select="run('ai.ask')">
        {{ t('query.toolbar.askAi') }}
        <ShortcutHint command-id="ai.ask" class="ml-auto" aria-hidden="true" />
      </CommonDropdownMenuItem>
      <CommonDropdownMenuItem
        v-if="canExplain"
        data-testid="query.toolbar.explainAi"
        @select="run('ai.explainQuery')"
      >
        {{ t('query.toolbar.explainAi') }}
        <ShortcutHint command-id="ai.explainQuery" class="ml-auto" aria-hidden="true" />
      </CommonDropdownMenuItem>
      <CommonDropdownMenuSeparator />
      <CommonDropdownMenuItem data-testid="query.toolbar.format" @select="run('query.format')">
        {{ t('query.toolbar.format') }}
        <ShortcutHint command-id="query.format" class="ml-auto" aria-hidden="true" />
      </CommonDropdownMenuItem>
      <CommonDropdownMenuItem
        v-if="tab.payload().savedQueryId"
        data-testid="query.toolbar.saveAs"
        @select="run('query.saveAs')"
      >
        {{ t('query.toolbar.saveAs') }}
        <ShortcutHint command-id="query.saveAs" class="ml-auto" aria-hidden="true" />
      </CommonDropdownMenuItem>
    </template>
  </CommonPageHeader>
</template>
