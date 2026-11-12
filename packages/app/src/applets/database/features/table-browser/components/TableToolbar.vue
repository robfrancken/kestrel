<script setup lang="ts">
import { CommonBadge, CommonButton, CommonSeparator, CommonTooltipProvider } from '@suite/ui-kit';
import { Copy, Filter, Plus, RefreshCw, TableProperties, Trash2 } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import ShortcutHint from '#app/shared/components/ShortcutHint.vue';
import type { FixAction } from '#app/shared/through-app';
import { useShellInternal } from '#app/shell/use-shell';
import type { TableTabController } from '../stores/table-tabs';
import { plain } from '../types';
import ColumnsMenu from './ColumnsMenu.vue';
import ToolbarButton from './ToolbarButton.vue';

// The table toolbar (WP 2.2 item 1): refresh, filters, columns, add, duplicate, delete, the pending-changes badge
// with Review & commit and Discard, Structure, and every feature's `tableToolbar` items (e.g. Export… from 2.5).
const props = defineProps<{
  controller: TableTabController;
  /** Why rows can't be edited, shown on the disabled edit buttons. */
  editDisabledReason: string | null;
  /** False on an engine without row edits (WP 5.5): Add row, Duplicate and Delete aren't offered at all. */
  rowEdits: boolean;
  hasSelection: boolean;
  /** "Fix this through the app" beside Review (workflow #4); null leaves it out. */
  fix: FixAction | null;
}>();
const emit = defineEmits<{
  refresh: [];
  toggleFilters: [];
  addRow: [];
  duplicate: [];
  delete: [];
  review: [];
  discard: [];
}>();
const shell = useShellInternal();
const i18n = useI18n();
const { t } = i18n;

const pending = computed(() => props.controller.edits.pending.value);
const ref = computed(() => props.controller.payload.value.ref);
const hasStructure = computed(() => shell.commands.exists('structure.open'));
// UI clarity: why Duplicate and Delete are disabled, or null when they aren't.
const selectionBlocked = computed(
  () => props.editDisabledReason ?? (props.hasSelection ? null : t('tableBrowser.toolbar.selectFirst')),
);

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

function run(command: string, args: unknown): void {
  void shell.commands.run(command, args, 'menu').catch(() => undefined);
}
</script>

<template>
  <CommonTooltipProvider :delay-duration="400">
    <div
      class="border-line flex min-h-11 flex-wrap items-center gap-2 border-b px-3 py-1"
      role="toolbar"
      :aria-label="t('tableBrowser.toolbar.label')"
      data-testid="tableBrowser.toolbar"
    >
      <ToolbarButton
        :label="t('tableBrowser.toolbar.refresh')"
        :icon="RefreshCw"
        command-id="tableBrowser.refresh"
        data-testid="tableBrowser.toolbar.refresh"
        @click="emit('refresh')"
      />
      <ToolbarButton
        :label="t('tableBrowser.toolbar.filters')"
        :icon="Filter"
        command-id="tableBrowser.toggleFilters"
        :pressed="controller.payload.value.filtersOpen"
        data-testid="tableBrowser.toolbar.filters"
        @click="emit('toggleFilters')"
      />
      <ColumnsMenu :controller="controller" />
      <template v-if="rowEdits">
        <CommonSeparator orientation="vertical" class="h-5" />
        <ToolbarButton
          :label="t('tableBrowser.toolbar.addRow')"
          :icon="Plus"
          command-id="tableBrowser.addRow"
          :disabled="editDisabledReason !== null"
          :disabled-reason="editDisabledReason"
          data-testid="tableBrowser.toolbar.addRow"
          @click="emit('addRow')"
        />
        <ToolbarButton
          :label="t('tableBrowser.toolbar.duplicate')"
          :icon="Copy"
          :disabled="selectionBlocked !== null"
          :disabled-reason="selectionBlocked"
          data-testid="tableBrowser.toolbar.duplicate"
          @click="emit('duplicate')"
        />
        <ToolbarButton
          :label="t('tableBrowser.toolbar.delete')"
          :icon="Trash2"
          :disabled="selectionBlocked !== null"
          :disabled-reason="selectionBlocked"
          data-testid="tableBrowser.toolbar.delete"
          @click="emit('delete')"
        />
      </template>
      <template v-if="pending > 0">
        <CommonSeparator orientation="vertical" class="h-5" />
        <CommonBadge variant="secondary" data-testid="tableBrowser.toolbar.pending">
          {{ t('tableBrowser.toolbar.pending', { count: pending }, pending) }}
        </CommonBadge>
        <CommonButton
          size="sm"
          variant="default"
          class="h-[30px]"
          data-testid="tableBrowser.toolbar.review"
          @click="emit('review')"
        >
          {{ t('tableBrowser.toolbar.review') }}
          <ShortcutHint command-id="tableBrowser.commit" class="ml-1" aria-hidden="true" />
        </CommonButton>
        <CommonButton
          v-if="fix"
          size="sm"
          variant="outline"
          class="h-[30px]"
          :disabled-reason="fix.reason"
          data-testid="tableBrowser.toolbar.fixThroughApp"
          @click="fix.run()"
        >
          {{ t('database.throughApp.fix') }}
        </CommonButton>
        <CommonButton
          size="sm"
          variant="outline"
          class="h-[30px]"
          data-testid="tableBrowser.toolbar.discard"
          @click="emit('discard')"
        >
          {{ t('tableBrowser.toolbar.discard', { count: pending }, pending) }}
        </CommonButton>
      </template>
      <div class="flex-1" />
      <CommonButton
        v-for="item in contributions"
        :key="item.command"
        size="sm"
        variant="outline"
        class="h-[30px]"
        :data-testid="`tableBrowser.toolbar.contribution.${item.command}`"
        @click="run(item.command, item.args)"
      >
        {{ item.label }}
      </CommonButton>
      <ToolbarButton
        v-if="hasStructure"
        :label="t('tableBrowser.toolbar.structure')"
        :icon="TableProperties"
        command-id="structure.open"
        data-testid="tableBrowser.toolbar.structure"
        @click="run('structure.open', { ref })"
      />
    </div>
  </CommonTooltipProvider>
</template>
