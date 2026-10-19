<script setup lang="ts">
import { computed } from 'vue';

import { inApplet } from '../registry';
import { useShellInternal } from '../use-shell';
import LazyFeatureComponent from './LazyFeatureComponent.vue';

// The status bar (design-language design §3): on the frame below the inset panel, secondary text, items 12 px apart.
// It sits under the applet, beside the rail: a hairline along its top and down its left edge turns the corner there,
// and carries on the inset panel's left edge when the sidebar is hidden.
const shell = useShellInternal();
const visible = computed(() =>
  shell.registry.statusBarItems.filter(
    (item) =>
      inApplet(shell.registry.appletOf.statusBarItem.get(item.id), shell.workspace.activeApplet) &&
      (item.when?.(shell.context.view) ?? true),
  ),
);
const left = computed(() => visible.value.filter((item) => item.align === 'left'));
const right = computed(() => visible.value.filter((item) => item.align === 'right'));
</script>

<template>
  <footer
    class="bg-frame text-text-2 border-line flex h-[30px] shrink-0 items-center gap-[12px] border-t border-l px-3.5 text-xs"
    data-testid="shell.statusbar"
  >
    <div class="flex min-w-0 items-center gap-[12px]">
      <div v-for="item in left" :key="item.id" :data-testid="`shell.statusbar.${item.id}`">
        <LazyFeatureComponent :loader="item.component" />
      </div>
    </div>
    <div class="ml-auto flex items-center gap-[12px]">
      <div v-for="item in right" :key="item.id" :data-testid="`shell.statusbar.${item.id}`">
        <LazyFeatureComponent :loader="item.component" />
      </div>
    </div>
  </footer>
</template>
