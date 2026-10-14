<script setup lang="ts">
import { CommonTooltipProvider } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShellInternal } from '../use-shell';
import LazyFeatureComponent from './LazyFeatureComponent.vue';

// The title bar (suite integration §5.1), shown only with `labs.projects` on: features' items (the Project and
// environment pickers) on the left, the applet's title on the right. It is a drag region except for its controls; on
// macOS it starts after the traffic lights and replaces the drag strips the switcher, sidebar and welcome view draw.
const shell = useShellInternal();
const { t } = useI18n();
const insetForTrafficLights = computed(
  () => shell.platform.isElectron && shell.platform.platform === 'darwin',
);
const appletTitle = computed(() => {
  const applet = shell.registry.applets.find((a) => a.id === shell.workspace.activeApplet);
  return applet ? t(applet.title) : '';
});
</script>

<template>
  <div
    class="bg-muted/40 flex h-[36px] shrink-0 items-center gap-1 overflow-hidden border-b pr-3 whitespace-nowrap"
    :class="insetForTrafficLights ? 'pl-[80px]' : 'pl-2'"
    style="-webkit-app-region: drag"
    data-testid="shell.titlebar"
  >
    <div
      class="flex min-w-0 shrink items-center gap-1"
      style="-webkit-app-region: no-drag"
      data-testid="shell.titlebar.items"
    >
      <CommonTooltipProvider :delay-duration="400">
        <LazyFeatureComponent
          v-for="item in shell.registry.titleBarItems"
          :key="item.id"
          :loader="item.component"
        />
      </CommonTooltipProvider>
    </div>
    <div class="min-w-0 flex-1" />
    <span class="text-muted-foreground truncate text-xs" data-testid="shell.titlebar.title">{{
      appletTitle
    }}</span>
  </div>
</template>
