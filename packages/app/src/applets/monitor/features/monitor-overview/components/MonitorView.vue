<script setup lang="ts">
import { computed, onMounted } from 'vue';
import { useI18n } from 'vue-i18n';

import LazyFeatureComponent from '#app/shell/components/LazyFeatureComponent.vue';
import { useShellInternal } from '#app/shell/use-shell';
import { useMonitorServersStore } from '../stores/servers';
import { useMonitorUiStore } from '../stores/ui';
import OverviewPage from './OverviewPage.vue';
import WatchDialog from './WatchDialog.vue';

// The monitor applet's whole view (monitor applet design §5.1): the overview, or a page over it: a server's, a
// Project's Dependencies or a finding's. The servers feature registers each page as a tab type (`monitor.server`,
// `monitor.dependencies`, `monitor.vulnerability`); this view draws it through the registry, as the deploy workbench
// draws its Server page, so neither feature imports the other.
const { t } = useI18n();
const store = useMonitorServersStore();
const ui = useMonitorUiStore();
const tabTypes = useShellInternal().registry.tabTypes;
const pageTab = computed(() => {
  const shown =
    ui.shown !== null
      ? { type: 'monitor.server', payload: ui.shown, key: ui.shown.serverId }
      : ui.page?.kind === 'dependencies'
        ? { type: 'monitor.dependencies', payload: ui.page, key: ui.page.projectId }
        : ui.page?.kind === 'vulnerability'
          ? { type: 'monitor.vulnerability', payload: ui.page, key: ui.page.findingId }
          : null;
  const registered = shown === null ? null : (tabTypes.get(shown.type) ?? null);
  if (shown === null || registered === null) return null;
  return {
    key: `${shown.type}:${shown.key}`,
    loader: registered.component,
    tab: {
      id: shown.type,
      type: shown.type,
      title: '',
      connectionId: null,
      pinned: false,
      payload: shown.payload,
    },
  };
});

onMounted(() => void store.load());
</script>

<template>
  <div class="bg-surface-1 dark:bg-surface-2 flex min-h-0 flex-1 flex-col" data-testid="monitor.view">
    <h1 class="sr-only">{{ t('monitor.fullTitle') }}</h1>
    <LazyFeatureComponent
      v-if="pageTab"
      :key="pageTab.key"
      :loader="pageTab.loader"
      :component-props="{ tab: pageTab.tab }"
    />
    <OverviewPage v-else />
    <WatchDialog />
  </div>
</template>
