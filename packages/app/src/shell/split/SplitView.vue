<script setup lang="ts">
import { computed, watch } from 'vue';

import { useShellInternal } from '../use-shell';
import { panes } from './model';
import SplitNode from './SplitNode.vue';

// The active connection's panes (WP 5.14, plan §2.4–§2.9): the layout tree, and the live region that says what a pane
// command did. When a pane closes under focus (its last tab closed with Mod+W),
// focus goes to the active pane rather than the page.
const shell = useShellInternal();
const layout = computed(() => shell.workspace.activeBucket?.groups ?? null);
const list = computed(() => (layout.value ? panes(layout.value.root) : []));
const numbers = computed(() => new Map(list.value.map((pane, i) => [pane.id, i + 1])));

watch(
  () => list.value.map((pane) => pane.id),
  (now, before) => {
    if (!before.some((id) => !now.includes(id))) return;
    const focused = document.activeElement;
    if (focused && focused !== document.body && focused.isConnected) return;
    const active = shell.workspace.activePane;
    if (active) void shell.paneUi.focus(active.id);
  },
  { flush: 'post' },
);
</script>

<template>
  <div class="flex h-full min-h-0 flex-col" data-testid="shell.split">
    <SplitNode v-if="layout" :node="layout.root" :path="[]" :numbers="numbers" :count="list.length" />
    <div class="sr-only" role="status" aria-live="polite" data-testid="shell.split.announcer">
      {{ shell.paneUi.message.value }}
    </div>
  </div>
</template>
