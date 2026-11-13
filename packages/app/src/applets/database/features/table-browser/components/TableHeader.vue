<script setup lang="ts">
import {
  CommonButton,
  CommonChip,
  CommonDropdownMenuItem,
  CommonIconTile,
  CommonPageHeader,
} from '@suite/ui-kit';
import { Layers, Table2 } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import EnvironmentBadge from '#app/shared/components/EnvironmentBadge.vue';
import ShortcutHint from '#app/shared/components/ShortcutHint.vue';
import type { FixAction } from '#app/shared/through-app';
import { useConnectionsStore } from '#app/shell/stores/connections';
import { useShellInternal } from '#app/shell/use-shell';
import { formatCount } from '../composables/format';
import type { TableTabController } from '../stores/table-tabs';
import { plain } from '../types';

// The table's page header (UI-4b; UI-21, board NebTable): a table tile, its name over chips for its connection and its rows, and the
// connection's environment badge; "Open in ER diagram" on the right while the ER diagram feature is there. Pending
// changes show in the floating pill under the grid (TableTab.vue), not here. "Fix this through the app" and every
// feature's `tableToolbar` items (Export… from 2.5) sit in the ··· menu.
const props = defineProps<{
  controller: TableTabController;
  /** "Fix this through the app" (workflow #4); null leaves it out. */
  fix: FixAction | null;
}>();
const shell = useShellInternal();
const connections = useConnectionsStore();
const i18n = useI18n();
const { t } = i18n;

const ref = computed(() => props.controller.payload.value.ref);
const connection = computed(() => connections.byId(ref.value.connectionId));
const database = computed(() => connection.value?.name ?? ref.value.database ?? '');
/** "48,210 rows", "About 2,000 rows", or null until the count arrives. */
const rows = computed(() => {
  const counted = props.controller.count.value;
  if (!counted) return null;
  const count = formatCount(counted.count);
  return counted.exact
    ? t('tableBrowser.header.rows', { count }, counted.count)
    : t('tableBrowser.header.rowsAbout', { count });
});
const hasEr = computed(() => shell.commands.exists('erDiagram.open'));

const contributions = computed(() => {
  const context = {
    ...shell.context.view,
    target: {
      ref: plain(ref.value),
      connectionId: ref.value.connectionId,
      tabId: props.controller.tabId,
      filters: props.controller.payload.value.filters ? plain(props.controller.payload.value.filters) : null,
      sort: plain(props.controller.payload.value.sort),
    },
  };
  return shell.registry.menus
    .filter(
      (m) =>
        m.menu === 'tableToolbar' &&
        m.command !== 'structure.open' &&
        shell.commands.exists(m.command) &&
        shell.commands.inScope(m.command) &&
        (m.when?.(context) ?? true),
    )
    .sort((a, b) => (a.group ?? '').localeCompare(b.group ?? '') || (a.order ?? 0) - (b.order ?? 0))
    .map((m) => {
      const key = m.title ?? shell.commands.get(m.command)?.title ?? m.command;
      return { command: m.command, label: i18n.te(key) ? t(key) : key, args: m.args?.(context) };
    });
});
const hasMenu = computed(() => props.fix !== null || contributions.value.length > 0);

function openEr(): void {
  void shell.commands.execute('erDiagram.open', { ref: plain(ref.value) }).catch(() => undefined);
}

function run(command: string, args: unknown): void {
  void shell.commands.run(command, args, 'menu').catch(() => undefined);
}
</script>

<template>
  <CommonPageHeader
    :menu-label="t('tableBrowser.header.menu', { table: ref.name })"
    class="px-8 pt-7 pb-4"
    data-testid="tableBrowser.header"
  >
    <template #lead>
      <CommonIconTile :size="44" applet="database"><Table2 aria-hidden="true" /></CommonIconTile>
    </template>
    <template #title>
      <span translate="no" data-testid="tableBrowser.header.title">{{ ref.name }}</span>
    </template>
    <template #status>
      <div class="flex flex-wrap items-center gap-2" data-testid="tableBrowser.header.status">
        <CommonChip translate="no" data-testid="tableBrowser.header.connection">{{ database }}</CommonChip>
        <CommonChip v-if="rows" data-testid="tableBrowser.header.rows">{{ rows }}</CommonChip>
        <EnvironmentBadge v-if="connection" :environment="connection.environment" :color="connection.color" />
      </div>
    </template>
    <template v-if="hasEr" #actions>
      <CommonButton variant="ghost" data-testid="tableBrowser.header.erDiagram" @click="openEr">
        <Layers aria-hidden="true" />
        {{ t('tableBrowser.header.erDiagram') }}
      </CommonButton>
    </template>
    <template v-if="hasMenu" #menu>
      <CommonDropdownMenuItem
        v-if="fix"
        :disabled="fix.reason !== null"
        class="flex-col items-start gap-0.5"
        data-testid="tableBrowser.toolbar.fixThroughApp"
        @select="fix.run()"
      >
        <span>{{ t('database.throughApp.fix') }}</span>
        <span v-if="fix.reason" class="text-text-3 text-xs">{{ fix.reason }}</span>
      </CommonDropdownMenuItem>
      <CommonDropdownMenuItem
        v-for="item in contributions"
        :key="item.command"
        :data-testid="`tableBrowser.toolbar.contribution.${item.command}`"
        @select="run(item.command, item.args)"
      >
        {{ item.label }}
        <ShortcutHint :command-id="item.command" class="ml-auto" aria-hidden="true" />
      </CommonDropdownMenuItem>
    </template>
  </CommonPageHeader>
</template>
