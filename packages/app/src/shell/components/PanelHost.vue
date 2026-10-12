<script setup lang="ts">
import { CommonButton } from '@suite/ui-kit';
import { X } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { inApplet } from '../registry';
import { useShellInternal } from '../use-shell';
import LazyFeatureComponent from './LazyFeatureComponent.vue';

// The right or bottom panel: one view at a time, chosen from the panels registered for that location.
const props = defineProps<{ location: 'right' | 'bottom' }>();
const shell = useShellInternal();
const { t } = useI18n();
const panels = computed(() =>
  shell.registry.panels.filter(
    (p) =>
      p.location === props.location &&
      inApplet(shell.registry.appletOf.panel.get(p.id), shell.workspace.activeApplet) &&
      (p.when?.(shell.context.view) ?? true),
  ),
);
const active = computed(
  () => panels.value.find((p) => p.id === shell.panels.active(props.location)) ?? panels.value[0] ?? null,
);
</script>

<template>
  <div class="bg-background flex h-full min-h-0 flex-col" :data-testid="`shell.panel.${location}`">
    <div class="flex h-8 shrink-0 items-center gap-1 border-b px-1">
      <!-- Only tabs in the tab list; Close sits beside it (WP 3.6, A11Y-2). -->
      <div class="flex min-w-0 flex-1 items-center gap-1" role="tablist" :aria-label="t('shell.panel.tabs')">
        <CommonButton
          v-for="panel in panels"
          :key="panel.id"
          size="sm"
          :variant="panel.id === active?.id ? 'secondary' : 'ghost'"
          role="tab"
          :aria-selected="panel.id === active?.id"
          :data-testid="`shell.panel.${location}.tab.${panel.id}`"
          @click="shell.panels.open(panel.id)"
        >
          <component :is="panel.icon" class="size-3.5" />
          {{ t(panel.title) }}
        </CommonButton>
      </div>
      <CommonButton
        class="ml-auto"
        size="icon"
        variant="ghost"
        :aria-label="t('shell.panel.close')"
        :data-testid="`shell.panel.${location}.close`"
        @click="shell.panels.close(location)"
      >
        <X class="size-3.5" />
      </CommonButton>
    </div>
    <div
      v-if="active"
      class="min-h-0 flex-1 overflow-auto"
      :data-testid="`shell.panel.${location}.${active.id}`"
    >
      <LazyFeatureComponent :loader="active.component" />
    </div>
  </div>
</template>
