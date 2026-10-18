<script setup lang="ts">
import { Annotation, Compartment, EditorState, type Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { onBeforeUnmount, onMounted, shallowRef, useTemplateRef, watch } from 'vue';

import {
  baseExtensions,
  readOnlyExtensions,
  setErrorLine,
  settingsExtensions,
  type PhpEditorSettings,
} from './php-editor/extensions';

// The PHP editor (run-code design §6 "Editor"): CodeMirror with @codemirror/lang-php, loaded with the first scratchpad
// tab (spec 03 §12). The host owns the text: edits go out as `update:modelValue`, and a new `modelValue` replaces the
// document only when it differs from what the editor has.
const props = withDefaults(
  defineProps<{
    modelValue: string;
    settings: PhpEditorSettings;
    /** The Project's classes, for completion. */
    classNames?: readonly string[];
    /** The 1-based line an exception came from, marked until the next edit; null clears it. */
    errorLine?: number | null;
    readOnly?: boolean;
    /** The text area's accessible name, localized by the host. */
    label: string;
  }>(),
  { classNames: () => [], errorLine: null, readOnly: false },
);
const emit = defineEmits<{ 'update:modelValue': [value: string] }>();

const host = useTemplateRef<HTMLDivElement>('host');
const view = shallowRef<EditorView | null>(null);
const settingsCompartment = new Compartment();
const readOnlyCompartment = new Compartment();
const labelCompartment = new Compartment();
/** What the editor last sent, so the host's echo of it isn't applied again. */
let lastEmitted: string | null = null;
/** Marks a change that applies the host's value, so it isn't sent back. */
const fromHost = Annotation.define<boolean>();

const classes = (): readonly string[] => props.classNames;
const ariaLabel = (text: string): Extension => EditorView.contentAttributes.of({ 'aria-label': text });

onMounted(() => {
  const parent = host.value;
  if (!parent) return;
  view.value = new EditorView({
    parent,
    state: EditorState.create({
      doc: props.modelValue,
      extensions: [
        baseExtensions(),
        settingsCompartment.of(settingsExtensions(props.settings, classes)),
        readOnlyCompartment.of(readOnlyExtensions(props.readOnly)),
        labelCompartment.of(ariaLabel(props.label)),
        EditorView.updateListener.of((update) => {
          if (!update.docChanged || update.transactions.every((tr) => tr.annotation(fromHost))) return;
          lastEmitted = update.state.doc.toString();
          emit('update:modelValue', lastEmitted);
        }),
      ],
    }),
  });
  if (props.errorLine !== null) view.value.dispatch({ effects: setErrorLine.of(props.errorLine) });
});

onBeforeUnmount(() => {
  view.value?.destroy();
  view.value = null;
});

watch(
  () => props.modelValue,
  (value) => {
    const current = view.value;
    if (!current || value === lastEmitted) return;
    const doc = current.state.doc.toString();
    if (doc === value) return;
    current.dispatch({ changes: { from: 0, to: doc.length, insert: value }, annotations: fromHost.of(true) });
  },
);
watch(
  () => props.errorLine,
  (line) => view.value?.dispatch({ effects: setErrorLine.of(line) }),
);
watch(
  () => ({ ...props.settings }),
  (settings) =>
    view.value?.dispatch({ effects: settingsCompartment.reconfigure(settingsExtensions(settings, classes)) }),
);
watch(
  () => props.readOnly,
  (readOnly) =>
    view.value?.dispatch({ effects: readOnlyCompartment.reconfigure(readOnlyExtensions(readOnly)) }),
);
watch(
  () => props.label,
  (text) => view.value?.dispatch({ effects: labelCompartment.reconfigure(ariaLabel(text)) }),
);

defineExpose({ focus: () => view.value?.focus() });
</script>

<template>
  <div ref="host" class="h-full min-h-0" data-testid="code.editor" />
</template>
