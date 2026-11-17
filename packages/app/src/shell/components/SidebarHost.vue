<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { inApplet } from '../registry';
import { useShellInternal } from '../use-shell';
import LazyFeatureComponent from './LazyFeatureComponent.vue';

// Sidebar panels stack (spec 02 §9.1) on the frame, with no fill of their own (design-language design §3 item 3). The
// title bar above is the window's drag region. A panel's heading sits as far from the top as the other applets' side
// panels put theirs (pt-5, as ScratchpadSidebar's).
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
</script>

<template>
  <aside
    class="text-text flex h-full min-h-0 flex-col"
    data-testid="shell.sidebar"
    @focusin="shell.context.set('focus', 'sidebar')"
  >
    <section
      v-for="panel in panels"
      :key="panel.id"
      class="border-line flex min-h-0 flex-1 flex-col border-b last:border-b-0"
      :data-testid="`shell.sidebar.${panel.id}`"
    >
      <h2 class="text-text-3 flex items-center gap-1.5 px-3 pt-5 pb-1.5 text-xs font-medium">
        <component :is="panel.icon" class="size-3.5" />
        {{ t(panel.title) }}
      </h2>
      <div class="min-h-0 flex-1 overflow-auto">
        <LazyFeatureComponent :loader="panel.component" />
      </div>
    </section>
  </aside>
</template>
