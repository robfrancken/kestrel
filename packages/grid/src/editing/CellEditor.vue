<script setup lang="ts">
import type { EditValue } from '@suite/contracts';
import type { Component } from 'vue';

import type { GridLabels } from '../labels';
import type { EditTarget } from './controller';
import type { EditMove } from './editor';
import BooleanEditor from './editors/BooleanEditor.vue';
import DateTimeEditor from './editors/DateTimeEditor.vue';
import EnumEditor from './editors/EnumEditor.vue';
import NumberEditor from './editors/NumberEditor.vue';
import TextEditor from './editors/TextEditor.vue';
import PopoverEditor from './PopoverEditor.vue';
import type { EditorKind } from './validate';

// The open editor, laid over its cell (WP 1.9 item 6). It sits in the pane outside the virtualized rows, so it
// stays mounted while its row scrolls out and back. Pointer and context-menu events stop here: a click in the
// editor is not a click on the grid. The default slot, when given, is the owner's editor for the column (an
// `editor-<column key>` slot of the grid) and replaces the built-in one.

defineProps<{ target: EditTarget; labels: GridLabels; left: number; top: number; width: number }>();
const emit = defineEmits<{ commit: [value: EditValue, move: EditMove]; cancel: [] }>();

const EDITORS: Record<EditorKind, Component> = {
  text: TextEditor,
  number: NumberEditor,
  boolean: BooleanEditor,
  enum: EnumEditor,
  datetime: DateTimeEditor,
  popover: PopoverEditor,
};
</script>

<template>
  <div
    data-testid="grid.editor"
    class="grid-cell-editor"
    :style="{ left: `${left}px`, top: `${top}px`, width: `${width}px` }"
    @pointerdown.stop
    @contextmenu.stop
  >
    <slot v-if="$slots.default" />
    <component
      :is="EDITORS[target.kind]"
      v-else
      :column="target.column"
      :value="target.value"
      :initial-text="target.initialText"
      :labels="labels"
      @commit="(value: EditValue, move: EditMove) => emit('commit', value, move)"
      @cancel="emit('cancel')"
    />
  </div>
</template>

<style scoped>
.grid-cell-editor {
  position: absolute;
  z-index: 2;
  height: var(--grid-row-height);
  background: var(--card);
  border: 1px solid var(--input);
  border-radius: var(--suite-radius-control);
}
</style>
