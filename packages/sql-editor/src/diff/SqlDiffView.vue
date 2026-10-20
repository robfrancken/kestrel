<script setup lang="ts">
import { MergeView } from '@codemirror/merge';
import { EditorState, type Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { onBeforeUnmount, onMounted, useTemplateRef, watch } from 'vue';

import type { SqlDiffViewProps } from '../api';
import { dialectExtensions, readOnlyExtensions, settingsExtensions } from '../cm/base';
import { diffTheme } from './theme';

// WP 5.12 (PR 6): two read-only SQL texts side by side, aligned, their differences marked and long unchanged runs
// collapsed (@codemirror/merge). The schema diff tab shows an object's DDL in it, source left, target right.
const props = withDefaults(defineProps<SqlDiffViewProps>(), { phrases: () => ({}) });

const host = useTemplateRef<HTMLDivElement>('host');
let merge: MergeView | null = null;

const side = (doc: string, label: string): { doc: string; extensions: Extension } => ({
  doc,
  extensions: [
    readOnlyExtensions(true),
    dialectExtensions(props.dialect),
    settingsExtensions({ ...props.settings, autocomplete: false }),
    diffTheme,
    EditorState.phrases.of(props.phrases),
    EditorView.contentAttributes.of({ 'aria-label': label }),
  ],
});

/**
 * Builds the view anew. The merge view collapses unchanged runs once, when it is created, so new texts need a new
 * view; a new item's DDL has nothing in common with the last one anyway.
 */
function render(): void {
  merge?.destroy();
  merge = null;
  const parent = host.value;
  if (!parent) return;
  merge = new MergeView({
    parent,
    a: side(props.left, props.leftLabel),
    b: side(props.right, props.rightLabel),
    collapseUnchanged: {},
  });
}

onMounted(render);
watch(() => ({ ...props, settings: { ...props.settings }, phrases: { ...props.phrases } }), render);
onBeforeUnmount(() => {
  merge?.destroy();
  merge = null;
});
</script>

<template>
  <!-- The view scrolls here; focusable so the keyboard can scroll it too (the sides are read-only). -->
  <div
    ref="host"
    class="sql-diff-view"
    style="height: 100%; min-height: 0; overflow: auto"
    tabindex="0"
    data-testid="sql-diff-view"
  />
</template>
