<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { inApplet } from '../registry';
import { useShellInternal } from '../use-shell';
import LazyFeatureComponent from './LazyFeatureComponent.vue';

// Sidebar panels stack (spec 02 §9.1); on macOS the top is a drag region beside the traffic lights (spec 03 §4).
const shell = useShellInternal();
const { t } = useI18n();
const panels = computed(() =>
  shell.registry.panels.filter(
    (p) =>
      p.location === 'sidebar' &&
      inApplet(shell.registry.appletOf.panel.get(p.id), shell.workspace.activeApplet) &&
      (p.when?.(shell.context.view) ?? true),
  ),
);
// The title bar, when it shows, is the drag region instead.
const dragRegion = computed(
  () => shell.platform.isElectron && shell.platform.platform === 'darwin' && !shell.titleBar.value,
);
</script>

<template>
  <aside
    class="bg-sidebar text-sidebar-foreground flex h-full min-h-0 flex-col"
    data-testid="shell.sidebar"
    @focusin="shell.context.set('focus', 'sidebar')"
  >
    <div v-if="dragRegion" class="h-9 shrink-0" style="-webkit-app-region: drag" />
    <section
      v-for="panel in panels"
      :key="panel.id"
      class="flex min-h-0 flex-1 flex-col border-b last:border-b-0"
      :data-testid="`shell.sidebar.${panel.id}`"
    >
      <h2 class="text-muted-foreground flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium">
        <component :is="panel.icon" class="size-3.5" />
        {{ t(panel.title) }}
      </h2>
      <div class="min-h-0 flex-1 overflow-auto">
        <LazyFeatureComponent :loader="panel.component" />
      </div>
    </section>
  </aside>
</template>
