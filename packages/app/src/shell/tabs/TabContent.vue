<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import EmptyState from '#app/shared/components/EmptyState.vue';
import { useShellInternal } from '../use-shell';
import LazyFeatureComponent from '../components/LazyFeatureComponent.vue';

const shell = useShellInternal();
const { t } = useI18n();
const tab = computed(() => shell.workspace.activeTab);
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
    <EmptyState v-if="!tab" :title="t('shell.tabs.empty')" :action="newTab" />
    <EmptyState
      v-else-if="!type"
      :title="t('shell.tabs.unavailable')"
      data-testid="shell.tabContent.unavailable"
    />
    <LazyFeatureComponent v-else :key="tab.id" :loader="type.component" :component-props="{ tab }" />
  </div>
</template>
