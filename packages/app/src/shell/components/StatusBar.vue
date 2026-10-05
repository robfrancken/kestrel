<script setup lang="ts">
import { computed } from 'vue';

import { inApplet } from '../registry';
import { useShellInternal } from '../use-shell';
import LazyFeatureComponent from './LazyFeatureComponent.vue';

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
    class="bg-muted/40 text-muted-foreground flex h-6 shrink-0 items-center gap-3 border-t px-2 text-xs"
    data-testid="shell.statusbar"
  >
    <div class="flex min-w-0 items-center gap-3">
      <div v-for="item in left" :key="item.id" :data-testid="`shell.statusbar.${item.id}`">
        <LazyFeatureComponent :loader="item.component" />
      </div>
    </div>
    <div class="ml-auto flex items-center gap-3">
      <div v-for="item in right" :key="item.id" :data-testid="`shell.statusbar.${item.id}`">
        <LazyFeatureComponent :loader="item.component" />
      </div>
    </div>
  </footer>
</template>
