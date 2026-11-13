<script setup lang="ts">
import { useElementSize } from '@vueuse/core';
import { computed, onBeforeUnmount, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShellInternal } from '../use-shell';
import { panes, tooSmall } from './model';
import PanesMenu from './PanesMenu.vue';
import PaneView from './PaneView.vue';
import SplitNode from './SplitNode.vue';

// The active connection's panes (WP 5.14, plan §2.4–§2.9): the layout tree, and the live region that says what a pane
// command did. When a pane closes under focus (its last tab closed with Mod+W), focus goes to the active pane rather
// than the page. A view too small for its panes shows the active one alone, with the Panes menu, and keeps the layout.
const shell = useShellInternal();
const { t, locale } = useI18n();
const root = useTemplateRef<HTMLElement>('root');
const { width, height } = useElementSize(root);
const layout = computed(() => shell.workspace.activeBucket?.groups ?? null);
const list = computed(() => (layout.value ? panes(layout.value.root) : []));
const numbers = computed(() => new Map(list.value.map((pane, i) => [pane.id, i + 1])));
const narrow = computed(() =>
  layout.value ? tooSmall(layout.value.root, width.value, height.value) : false,
);
const shownPane = computed(() => shell.workspace.activePane);

watch(
  narrow,
  (now) => {
    shell.workspace.narrow = now;
    if (now) shell.paneUi.announce(t('shell.split.announce.narrow'));
  },
  { immediate: true },
);
onBeforeUnmount(() => {
  shell.workspace.narrow = false;
});
// What was said is in the language it was said in: a language switch clears it rather than leave it stale (WP 5.22).
watch(locale, () => shell.paneUi.announce(''));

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
  <div
    ref="root"
    class="flex h-full min-h-0 flex-col"
    :class="list.length > 1 && !narrow ? 'p-1.5' : ''"
    data-testid="shell.split"
  >
    <PaneView
      v-if="narrow && shownPane"
      :key="shownPane.id"
      :pane-id="shownPane.id"
      :number="numbers.get(shownPane.id) ?? 1"
      :count="list.length"
    >
      <template #strip-end>
        <PanesMenu :number="numbers.get(shownPane.id) ?? 1" :count="list.length" />
      </template>
    </PaneView>
    <SplitNode v-else-if="layout" :node="layout.root" :path="[]" :numbers="numbers" :count="list.length" />
    <div class="sr-only" role="status" aria-live="polite" data-testid="shell.split.announcer">
      {{ shell.paneUi.message.value }}
    </div>
  </div>
</template>
