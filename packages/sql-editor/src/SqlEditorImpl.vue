<script setup lang="ts">
import { isolateHistory } from '@codemirror/commands';
import { Compartment, EditorSelection, EditorState, type Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { onBeforeUnmount, onMounted, shallowRef, toRaw, useTemplateRef, watch } from 'vue';

import { aiClipboard } from './ai/clipboard';
import { aiMarksExtension, aiTextIn, exportMarks } from './ai/marks';
import { showSuggestion, suggestionExtension, suggestionShowing } from './ai/suggestion';
import type {
  CursorChangeEvent,
  ErrorMarker,
  ExCommandEvent,
  RunEvent,
  SqlEditorApi,
  SqlEditorProps,
} from './api';
import { baseExtensions, dialectExtensions, readOnlyExtensions, settingsExtensions } from './cm/base';
import { schemaProviderFacet } from './cm/completion/source';
import { currentStatement } from './cm/current-statement';
import { errorMarkersSpec } from './cm/diagnostics';
import { formatListener } from './cm/format';
import { EDITOR_COMMANDS, editorKeymap } from './cm/keymap';
import { runExtensions, runHintText, runListener } from './cm/run';
import { insertSnippet, snippetsFacet } from './cm/snippets';
import { diffChange, fromHost } from './cm/sync';
import { keyBindingsExtension } from './cm/vim';

const props = withDefaults(defineProps<SqlEditorProps>(), {
  schemaProvider: undefined,
  readOnly: false,
  errorMarkers: () => [],
  keymap: () => ({}),
  noStatementHint: 'No statement at the cursor',
  phrases: () => ({}),
  label: 'SQL',
  keyBindings: 'default',
  reservedKeys: () => [],
  snippets: () => [],
  aiMarks: null,
});

const emit = defineEmits<{
  'update:modelValue': [value: string];
  run: [event: RunEvent];
  'cursor-change': [event: CursorChangeEvent];
  format: [];
  'ex-command': [event: ExCommandEvent];
}>();

const host = useTemplateRef<HTMLDivElement>('host');
const view = shallowRef<EditorView | null>(null);

const readOnlyCompartment = new Compartment();
const dialectCompartment = new Compartment();
const settingsCompartment = new Compartment();
const hintCompartment = new Compartment();
const providerCompartment = new Compartment();
const keymapCompartment = new Compartment();
const phrasesCompartment = new Compartment();
const labelCompartment = new Compartment();
const keyBindingsCompartment = new Compartment();
const snippetsCompartment = new Compartment();

/** The value last emitted as `update:modelValue` (compared by identity, so a large document isn't re-read). */
let lastEmitted: string | null = null;

/**
 * Turning a document of several megabytes into a string takes milliseconds, too long to do on every keystroke
 * (acceptance criterion 4). Above this size, `update:modelValue` is emitted at most every EMIT_INTERVAL_MS, and
 * always before a run or format event, on blur and on unmount.
 */
const LARGE_DOC = 1_000_000;
const EMIT_INTERVAL_MS = 100;
let emitTimer: ReturnType<typeof setTimeout> | null = null;

function emitValue(): void {
  if (emitTimer !== null) clearTimeout(emitTimer);
  emitTimer = null;
  const current = view.value;
  if (!current) return;
  lastEmitted = current.state.doc.toString();
  emit('update:modelValue', lastEmitted);
}

/** Emits a pending value now. */
function flushValue(): void {
  if (emitTimer !== null) emitValue();
}

const listener = EditorView.updateListener.of((update) => {
  if (update.docChanged && !update.transactions.some((tr) => tr.annotation(fromHost))) {
    if (update.state.doc.length < LARGE_DOC) emitValue();
    else emitTimer ??= setTimeout(emitValue, EMIT_INTERVAL_MS);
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
        providerCompartment.of(schemaProviderFacet.of(props.schemaProvider && toRaw(props.schemaProvider))),
        currentStatement(),
        formatListener.of(() => {
          flushValue();
          emit('format');
        }),
        EditorView.domEventHandlers({ blur: () => flushValue() }),
        runExtensions(),
        runListener.of((event) => {
          flushValue();
          emit('run', event);
        }),
        hintCompartment.of(runHintText.of(props.noStatementHint)),
        keymapCompartment.of(editorKeymap(props.keymap)),
        phrasesCompartment.of(EditorState.phrases.of(props.phrases)),
        labelCompartment.of(EditorView.contentAttributes.of({ 'aria-label': props.label })),
        // WP 5.17: AI suggestions and marks. Before the key bindings, so a suggestion's keys go ahead of Vim's.
        aiMarksExtension(props.aiMarks, props.modelValue),
        aiClipboard(),
        suggestionExtension(),
        keyBindingsCompartment.of([]),
        snippetsCompartment.of(snippetsFacet.of(props.snippets)),
        listener,
      ],
    }),
  });
  if (props.errorMarkers.length > 0) showErrorMarkers(props.errorMarkers);
  if (props.keyBindings !== 'default') void applyKeyBindings();
});

function showErrorMarkers(markers: readonly ErrorMarker[]): void {
  const current = view.value;
  if (current) current.dispatch(errorMarkersSpec(current.state, markers));
}

watch(() => props.errorMarkers, showErrorMarkers);

onBeforeUnmount(() => {
  flushValue();
  view.value?.destroy();
  view.value = null;
});

watch(
  () => props.modelValue,
  (value) => {
    const current = view.value;
    if (!current) return;
    // The host echoing what we just emitted: nothing to do, and no need to compare a large document.
    if (value === lastEmitted) return;
    lastEmitted = null;
    if (emitTimer !== null) clearTimeout(emitTimer);
    emitTimer = null;
    const changes = diffChange(current.state.doc, value);
    if (changes) current.dispatch({ changes, annotations: [fromHost.of(true), isolateHistory.of('full')] });
  },
);

/** Reconfigures `compartment` with `build(value)` whenever `source()` changes. */
function follow<T>(compartment: Compartment, source: () => T, build: (value: T) => Extension): void {
  watch(source, (value) => view.value?.dispatch({ effects: compartment.reconfigure(build(value)) }));
}

follow(readOnlyCompartment, () => props.readOnly, readOnlyExtensions);
follow(dialectCompartment, () => props.dialect, dialectExtensions);
follow(settingsCompartment, () => ({ ...props.settings }), settingsExtensions);
follow(
  providerCompartment,
  () => props.schemaProvider,
  (provider) => schemaProviderFacet.of(provider && toRaw(provider)),
);
follow(
  hintCompartment,
  () => props.noStatementHint,
  (hint) => runHintText.of(hint),
);
follow(keymapCompartment, () => ({ ...props.keymap }), editorKeymap);
follow(
  phrasesCompartment,
  () => ({ ...props.phrases }),
  (phrases) => EditorState.phrases.of(phrases),
);

follow(
  labelCompartment,
  () => props.label,
  (label) => EditorView.contentAttributes.of({ 'aria-label': label }),
);
follow(
  snippetsCompartment,
  () => props.snippets,
  (snippets) => snippetsFacet.of(snippets),
);

/** The latest key-bindings change. Vim loads asynchronously; a load that finishes after a newer change is dropped. */
let keyBindingsChange = 0;

async function applyKeyBindings(): Promise<void> {
  const change = ++keyBindingsChange;
  const options = {
    reservedKeys: [...props.reservedKeys],
    keymap: { ...props.keymap },
    onExCommand: (name: ExCommandEvent['name']) => emit('ex-command', { name }),
  };
  // If the extension's chunk can't load, the editor keeps its default keys; the next change tries again.
  const extension = await keyBindingsExtension(props.keyBindings, options).catch((): Extension => []);
  if (change === keyBindingsChange)
    view.value?.dispatch({ effects: keyBindingsCompartment.reconfigure(extension) });
}

// Compared by content: the host recomputes its reserved keys whenever the app's context changes.
watch(
  [() => props.keyBindings, () => props.reservedKeys.join('\n'), () => JSON.stringify(props.keymap)],
  () => void applyKeyBindings(),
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
  format: () => {
    flushValue();
    emit('format');
  },
  formatWith: (fn) => {
    const current = view.value;
    if (!current) return;
    const changes = diffChange(current.state.doc, fn(current.state.doc.toString()));
    if (changes) current.dispatch({ changes, userEvent: 'format', annotations: isolateHistory.of('full') });
  },
  exec: (commandId) => {
    const current = view.value;
    const command = Object.hasOwn(EDITOR_COMMANDS, commandId) ? EDITOR_COMMANDS[commandId] : undefined;
    if (!current || !command) return false;
    current.focus();
    return command.run(current);
  },
  insertText: (text) => {
    const current = view.value;
    if (!current) return;
    current.dispatch(current.state.replaceSelection(text), { userEvent: 'input' });
  },
  insertSnippet: (body) => {
    const current = view.value;
    if (current) insertSnippet(current, body);
  },
  showSuggestion: (suggestion) => {
    const current = view.value;
    return current ? showSuggestion(current, suggestion) : Promise.resolve('reject');
  },
  suggestionShowing: () => {
    const current = view.value;
    return !!current && suggestionShowing(current.state);
  },
  aiTextIn: (from, to) => {
    const current = view.value;
    return !!current && aiTextIn(current.state, from, to);
  },
  aiMarks: () => {
    const current = view.value;
    return current ? exportMarks(current.state) : { text: props.modelValue, ranges: [] };
  },
  cursorCoords: () => {
    const current = view.value;
    const rect = current?.coordsAtPos(current.state.selection.main.head);
    return rect ? { left: rect.left, top: rect.top, bottom: rect.bottom } : null;
  },
};

defineExpose(api);
</script>

<template>
  <div ref="host" class="sql-editor" style="height: 100%; min-height: 0" data-testid="sql-editor" />
</template>
