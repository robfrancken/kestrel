<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import EmptyState from '../../shared/components/EmptyState.vue';
import { useShellInternal } from '../use-shell';
import LazyFeatureComponent from './LazyFeatureComponent.vue';

const shell = useShellInternal();
const { t } = useI18n();
const tab = computed(() => shell.workspace.activeTab);
const type = computed(() => (tab.value ? (shell.registry.tabTypes.get(tab.value.type) ?? null) : null));
</script>

<template>
  <div
    class="min-h-0 flex-1 overflow-hidden"
    role="tabpanel"
    data-testid="shell.tabContent"
    @focusin="shell.context.set('focus', 'other')"
  >
    <EmptyState v-if="!tab" :title="t('shell.tabs.empty')" />
    <EmptyState
      v-else-if="!type"
      :title="t('shell.tabs.unavailable')"
      data-testid="shell.tabContent.unavailable"
    />
    <LazyFeatureComponent v-else :key="tab.id" :loader="type.component" :component-props="{ tab }" />
  </div>
</template>
