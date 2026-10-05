<script setup lang="ts">
import { isolateHistory } from '@codemirror/commands';
import { Compartment, EditorSelection, EditorState, Prec } from '@codemirror/state';
import { EditorView, keymap as cmKeymap } from '@codemirror/view';
import { onBeforeUnmount, onMounted, shallowRef, useTemplateRef, watch } from 'vue';

import type { CursorChangeEvent, ErrorMarker, RunEvent, SqlEditorApi, SqlEditorProps } from './api';
import { baseExtensions, dialectExtensions, readOnlyExtensions, settingsExtensions } from './cm/base';
import { schemaProviderFacet } from './cm/completion/source';
import { currentStatement } from './cm/current-statement';
import { diagnosticsExtensions, errorMarkersSpec } from './cm/diagnostics';
import { formatListener, requestFormat } from './cm/format';
import { runAll, runExtensions, runHintText, runListener, runStatement } from './cm/run';
import { diffChange, fromHost } from './cm/sync';

const props = withDefaults(defineProps<SqlEditorProps>(), {
  schemaProvider: undefined,
  readOnly: false,
  errorMarkers: () => [],
  keymap: () => ({}),
  noStatementHint: 'No statement at the cursor',
  phrases: () => ({}),
});

const emit = defineEmits<{
  'update:modelValue': [value: string];
  run: [event: RunEvent];
  'cursor-change': [event: CursorChangeEvent];
  format: [];
}>();

const host = useTemplateRef<HTMLDivElement>('host');
const view = shallowRef<EditorView | null>(null);

const readOnlyCompartment = new Compartment();
const dialectCompartment = new Compartment();
const settingsCompartment = new Compartment();
const hintCompartment = new Compartment();
const providerCompartment = new Compartment();

const listener = EditorView.updateListener.of((update) => {
  if (update.docChanged && !update.transactions.some((tr) => tr.annotation(fromHost))) {
    emit('update:modelValue', update.state.doc.toString());
  }
  if (update.selectionSet) {
    const { from, to, head } = update.state.selection.main;
    emit('cursor-change', { offset: head, selection: from === to ? null : { from, to } });
  }
});

onMounted(() => {
  const parent = host.value;
  if (!parent) return;
  view.value = new EditorView({
    parent,
    state: EditorState.create({
      doc: props.modelValue,
      extensions: [
        baseExtensions(),
        dialectCompartment.of(dialectExtensions(props.dialect)),
        settingsCompartment.of(settingsExtensions(props.settings)),
        readOnlyCompartment.of(readOnlyExtensions(props.readOnly)),
        providerCompartment.of(schemaProviderFacet.of(props.schemaProvider)),
        currentStatement(),
        diagnosticsExtensions(),
        formatListener.of(() => emit('format')),
        runExtensions(),
        runListener.of((event) => emit('run', event)),
        hintCompartment.of(runHintText.of(props.noStatementHint)),
        Prec.high(
          cmKeymap.of([
            { key: 'Mod-Enter', run: runStatement },
            { key: 'Mod-Shift-Enter', run: runAll },
            { key: 'Shift-Alt-f', run: requestFormat },
          ]),
        ),
        listener,
      ],
    }),
  });
  if (props.errorMarkers.length > 0) showErrorMarkers(props.errorMarkers);
});

function showErrorMarkers(markers: readonly ErrorMarker[]): void {
  const current = view.value;
  if (current) current.dispatch(errorMarkersSpec(current.state, markers));
}

watch(() => props.errorMarkers, showErrorMarkers);

onBeforeUnmount(() => {
  view.value?.destroy();
  view.value = null;
});

watch(
  () => props.modelValue,
  (value) => {
    const current = view.value;
    if (!current) return;
    const changes = diffChange(current.state.doc, value);
    if (changes) current.dispatch({ changes, annotations: [fromHost.of(true), isolateHistory.of('full')] });
  },
);

watch(
  () => props.readOnly,
  (readOnly) =>
    view.value?.dispatch({ effects: readOnlyCompartment.reconfigure(readOnlyExtensions(readOnly)) }),
);

const clamp = (offset: number): number => Math.max(0, Math.min(offset, view.value?.state.doc.length ?? 0));

const api: SqlEditorApi = {
  focus: () => view.value?.focus(),
  setCursor: (offset) => view.value?.dispatch({ selection: { anchor: clamp(offset) }, scrollIntoView: true }),
  revealRange: (from, to) =>
    view.value?.dispatch({
      selection: EditorSelection.single(clamp(from), clamp(to)),
      effects: EditorView.scrollIntoView(clamp(from), { y: 'center' }),
    }),
  format: () => emit('format'),
  formatWith: (fn) => {
    const current = view.value;
    if (!current) return;
    const changes = diffChange(current.state.doc, fn(current.state.doc.toString()));
    if (changes) current.dispatch({ changes, userEvent: 'format', annotations: isolateHistory.of('full') });
  },
  insertText: (text) => {
    const current = view.value;
    if (!current) return;
    current.dispatch(current.state.replaceSelection(text), { userEvent: 'input' });
  },
};

defineExpose(api);
</script>

<template>
  <div ref="host" class="sql-editor h-full min-h-0" data-testid="sql-editor" />
</template>
