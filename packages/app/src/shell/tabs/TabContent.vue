<script setup lang="ts">
import { CommonButton } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import EmptyState from '#app/shared/components/EmptyState.vue';
import LazyFeatureComponent from '../components/LazyFeatureComponent.vue';
import { panes } from '../split/model';
import { useShellInternal } from '../use-shell';

// One pane's content (WP 5.14): its front tab, rendered as the one tab was before panes. A tab moved here from another
// pane mounts its new component only after the old one has unmounted (its unmount hooks detach editors and views):
// LazyFeatureComponent loads each instance's component asynchronously, after the render that removed the old one.
// An empty pane says so, offers a new query, and to close it.
const props = defineProps<{ paneId: string; number: number; count: number }>();
const shell = useShellInternal();
const { t } = useI18n();
const pane = computed(() => {
  const layout = shell.workspace.activeBucket?.groups;
  return layout ? (panes(layout.root).find((p) => p.id === props.paneId) ?? null) : null;
});
const tab = computed(() => shell.workspace.tabs.find((t) => t.id === pane.value?.activeTabId) ?? null);
/** No tab open: the one next action is a new query tab, when the query feature is there (features own commands). */
const NEW_TAB = 'query.newTab';
const newTab = computed(() => {
  const command = shell.registry.commands.get(NEW_TAB);
  return command ? { label: t(command.title), commandId: NEW_TAB } : undefined;
});
const type = computed(() => (tab.value ? (shell.registry.tabTypes.get(tab.value.type) ?? null) : null));
</script>

<template>
  <div
    class="min-h-0 flex-1 overflow-hidden"
    role="tabpanel"
    data-testid="shell.tabContent"
    @focusin="shell.context.set('focus', 'other')"
  >
    <div v-if="!tab" class="h-full" :data-testid="`shell.pane.${number}.empty`">
      <EmptyState :title="count > 1 ? t('shell.split.empty') : t('shell.tabs.empty')" :action="newTab">
        <CommonButton
          v-if="count > 1"
          variant="ghost"
          size="sm"
          :data-testid="`shell.pane.${number}.close`"
          @click="shell.tabs.closePane(paneId)"
        >
          {{ t('shell.command.closePane') }}
        </CommonButton>
      </EmptyState>
    </div>
    <EmptyState
      v-else-if="!type"
      :title="t('shell.tabs.unavailable')"
      data-testid="shell.tabContent.unavailable"
    />
    <LazyFeatureComponent v-else :key="tab.id" :loader="type.component" :component-props="{ tab }" />
  </div>
</template>
