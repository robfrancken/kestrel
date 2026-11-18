<script setup lang="ts">
import type { EditorSplit } from '@suite/contracts';
import { CommonResizableHandle, CommonResizablePanel, CommonResizablePanelGroup } from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

import { useShellInternal } from '../use-shell';
import { PANE_MIN_PERCENT, panes } from './model';
import PaneView from './PaneView.vue';

// One node of the layout tree (WP 5.14, plan §2.7): a pane, or a split of its children side by side (row) or stacked
// (column) with a handle between each two. Sizes are percent here and fractions in the layout; a handle resizes by
// pointer or by the arrow keys, 5 % a step. v2 (board ShellSplit): the handle is the gap between two pane cards, with
// a short grip in its middle.
defineOptions({ name: 'SplitNode' });
const props = defineProps<{
  node: EditorSplit;
  /** Child indexes from the root to this node. */
  path: number[];
  /** Each pane's number, 1–4 in reading order. */
  numbers: ReadonlyMap<string, number>;
  count: number;
}>();
const shell = useShellInternal();
const HANDLE =
  'bg-transparent w-1.5 data-[orientation=vertical]:h-1.5 before:absolute before:h-8 before:w-1 before:rounded-full before:bg-line-strong data-[orientation=vertical]:before:h-1 data-[orientation=vertical]:before:w-8';
const { t } = useI18n();

/** A pane by its id; a split by its first pane's, which no other split shares. */
const keyOf = (node: EditorSplit): string =>
  node.kind === 'group' ? node.id : `split:${panes(node)[0]?.id}`;
/** A handle is named after the first pane after it (unique: each handle precedes a different first pane). */
const numberAfter = (node: EditorSplit): number => props.numbers.get(panes(node)[0]?.id ?? '') ?? 0;

/** Keeps the sizes the user dragged or keyed to, skipping the event that only reports what is there. */
function onLayout(sizes: number[]): void {
  if (props.node.kind !== 'split') return;
  const current = props.node.sizes;
  const same =
    sizes.length === current.length &&
    sizes.every((size, i) => Math.abs(size / 100 - (current[i] ?? 0)) < 0.0005);
  if (!same) shell.tabs.resize(props.path, sizes);
}
</script>

<template>
  <PaneView
    v-if="node.kind === 'group'"
    :pane-id="node.id"
    :number="numbers.get(node.id) ?? 1"
    :count="count"
  />
  <CommonResizablePanelGroup
    v-else
    :direction="node.direction === 'row' ? 'horizontal' : 'vertical'"
    :keyboard-resize-by="5"
    class="h-full min-h-0"
    @layout="onLayout"
  >
    <template v-for="(child, i) in node.children" :key="keyOf(child)">
      <CommonResizableHandle
        v-if="i > 0"
        :class="HANDLE"
        :aria-label="t('shell.split.resize')"
        :data-testid="`shell.split.handle.${numberAfter(child)}`"
      />
      <CommonResizablePanel
        :id="`pane-${keyOf(child)}`"
        :order="i + 1"
        :default-size="(node.sizes[i] ?? 0) * 100"
        :min-size="PANE_MIN_PERCENT"
      >
        <SplitNode :node="child" :path="[...path, i]" :numbers="numbers" :count="count" />
      </CommonResizablePanel>
    </template>
  </CommonResizablePanelGroup>
</template>
