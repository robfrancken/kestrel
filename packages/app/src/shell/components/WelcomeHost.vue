<script setup lang="ts">
import { useI18n } from 'vue-i18n';

import { computed } from 'vue';

import EmptyState from '../../shared/components/EmptyState.vue';
import { useShellInternal } from '../use-shell';
import LazyFeatureComponent from './LazyFeatureComponent.vue';

// The applet on screen's welcome view (spec 03 §4.1): the database applet's comes from the connections feature and shows
// while no connection is active. A suite-wide feature's welcome view is the fallback.
const shell = useShellInternal();
const { t } = useI18n();
// macOS draws the traffic lights over the content (hiddenInset): a strip the window can be dragged by, as the
// sidebar has in a workspace (WP 3.6, PLAT-1).
// The title bar, when it shows, is the drag region instead.
const dragRegion = computed(
  () => shell.platform.isElectron && shell.platform.platform === 'darwin' && !shell.titleBar.value,
);
const welcome = computed(
  () =>
    shell.registry.welcomeViews.get(shell.workspace.activeApplet) ??
    shell.registry.welcomeViews.get(null) ??
    null,
);
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col" data-testid="shell.welcome">
    <div
      v-if="dragRegion"
      class="h-6 shrink-0"
      style="-webkit-app-region: drag"
      data-testid="shell.welcome.drag"
    />
    <LazyFeatureComponent v-if="welcome" :key="shell.workspace.activeApplet" :loader="welcome" />
    <EmptyState v-else :title="t('shell.welcome.title')" :description="t('shell.welcome.body')" />
  </div>
</template>
