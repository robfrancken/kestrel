<script setup lang="ts">
import { CommonButton, CommonDropdownMenuItem, CommonPageHeader, CommonStatusLine } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import ShortcutHint from '#app/shared/components/ShortcutHint.vue';
import TableViewSwitch from '#app/shared/components/TableViewSwitch.vue';
import type { FixAction } from '#app/shared/through-app';
import { useConnectionsStore } from '#app/shell/stores/connections';
import { useShellInternal } from '#app/shell/use-shell';
import { formatCount } from '../composables/format';
import type { TableTabController } from '../stores/table-tabs';
import { plain } from '../types';

// The table's page header (UI-4b, board NebTable): its name; one line of status in words, the rows in the database
// and the changes that aren't saved yet; "Review N changes" as the main button, with "Undo changes" beside it, once
// there are changes. UI-15 (boards NebStructure, NebRowDetail): the Data / Structure switch sits before them while
// the structure feature is there. "Fix this through the app" and every feature's `tableToolbar` items (Export… from
// 2.5) sit in the ··· menu.
const props = defineProps<{
  controller: TableTabController;
  /** "Fix this through the app" (workflow #4); null leaves it out. */
  fix: FixAction | null;
}>();
const emit = defineEmits<{ review: []; discard: [] }>();
const shell = useShellInternal();
const connections = useConnectionsStore();
const i18n = useI18n();
const { t } = i18n;

const pending = computed(() => props.controller.edits.pending.value);
const ref = computed(() => props.controller.payload.value.ref);
const database = computed(() => connections.byId(ref.value.connectionId)?.name ?? ref.value.database ?? '');
const rows = computed(() => {
  const counted = props.controller.count.value;
  if (!counted) return t('tableBrowser.header.rowsUnknown', { database: database.value });
  const count = formatCount(counted.count);
  return counted.exact
    ? t('tableBrowser.header.rows', { count, database: database.value }, counted.count)
    : t('tableBrowser.header.rowsAbout', { count, database: database.value });
});
const hasStructure = computed(() => shell.commands.exists('structure.open'));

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

function run(command: string, args: unknown): void {
  void shell.commands.run(command, args, 'menu').catch(() => undefined);
}
</script>

<template>
  <CommonPageHeader
    :menu-label="t('tableBrowser.header.menu', { table: ref.name })"
    class="px-6 pt-5 pb-3"
    data-testid="tableBrowser.header"
  >
    <template #title>
      <span translate="no" data-testid="tableBrowser.header.title">{{ ref.name }}</span>
    </template>
    <template #status>
      <CommonStatusLine :tone="pending > 0 ? 'warning' : 'neutral'" data-testid="tableBrowser.header.status">
        <span data-testid="tableBrowser.header.rows">{{ rows }}</span>
        <template v-if="pending > 0">
          {{ ' '
          }}<span data-testid="tableBrowser.toolbar.pending">{{
            t('tableBrowser.header.pending', { count: formatCount(pending) }, pending)
          }}</span>
        </template>
      </CommonStatusLine>
    </template>
    <template v-if="pending > 0 || hasStructure" #actions>
      <TableViewSwitch
        v-if="hasStructure"
        current="data"
        :table-ref="ref"
        test-id-prefix="tableBrowser.header"
      />
      <CommonButton
        v-if="pending > 0"
        variant="secondary"
        data-testid="tableBrowser.toolbar.discard"
        @click="emit('discard')"
      >
        {{ t('tableBrowser.header.undo') }}
      </CommonButton>
      <CommonButton v-if="pending > 0" data-testid="tableBrowser.toolbar.review" @click="emit('review')">
        {{ t('tableBrowser.toolbar.review', { count: formatCount(pending) }, pending) }}
        <ShortcutHint command-id="tableBrowser.commit" class="ml-1" aria-hidden="true" />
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
