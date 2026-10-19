<script setup lang="ts">
import { CommonTooltipProvider } from '@suite/ui-kit';
import { computed } from 'vue';

import { useEnvironmentCue } from '../cue';
import { useShellInternal } from '../use-shell';
import TitleBreadcrumb from './TitleBreadcrumb.vue';
import LazyFeatureComponent from './LazyFeatureComponent.vue';
import SearchField from './SearchField.vue';

// The title bar (suite integration §5.1, design-language design §3 item 1), always shown: features' items (the Project
// and environment pickers, which show only with labs.projects on) left, the breadcrumb centred, the search field right.
// It is the window's drag region except for its controls; on macOS it starts after the traffic lights. Production and
// staging tint the whole bar in their cue colour (§3 item 5): data-env-tint and --env-tint-color, which the ui-kit's
// styles.css turns into the tint and text that stays readable on it. On Windows and Linux it sits under the native
// frame.
const shell = useShellInternal();
const cue = useEnvironmentCue();
const insetForTrafficLights = computed(
  () => shell.platform.isElectron && shell.platform.platform === 'darwin',
);
const tint = computed(() => cue.value?.color ?? null);
</script>

<template>
  <div
    class="bg-frame flex h-[44px] shrink-0 items-center gap-2 overflow-hidden pr-3 whitespace-nowrap"
    :class="insetForTrafficLights ? 'pl-[80px]' : 'pl-3'"
    style="-webkit-app-region: drag"
    :style="tint ? { '--env-tint-color': tint } : undefined"
    :data-env-tint="tint ? '' : undefined"
    data-testid="shell.titlebar"
  >
    <CommonTooltipProvider :delay-duration="400">
      <div
        class="flex min-w-0 shrink items-center gap-2"
        style="-webkit-app-region: no-drag"
        data-testid="shell.titlebar.items"
      >
        <LazyFeatureComponent
          v-for="item in shell.registry.titleBarItems"
          :key="item.id"
          :loader="item.component"
        />
      </div>
      <TitleBreadcrumb />
      <SearchField />
    </CommonTooltipProvider>
  </div>
</template>
