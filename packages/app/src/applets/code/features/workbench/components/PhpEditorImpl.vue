<script setup lang="ts">
import type { CodeLintFinding } from '@suite/contracts';
import { isolateHistory } from '@codemirror/commands';
import { setDiagnostics, type Diagnostic } from '@codemirror/lint';
import {
  Annotation,
  Compartment,
  EditorSelection,
  EditorState,
  type Extension,
  type Text,
} from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { onBeforeUnmount, onMounted, shallowRef, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { lensGutter, setLensMarks, type LensMark } from './LensGutter';
import {
  baseExtensions,
  readOnlyExtensions,
  setErrorLine,
  settingsExtensions,
  type PhpEditorSettings,
} from './php-editor/extensions';

// The PHP editor (run-code design §6 "Editor"): CodeMirror with @codemirror/lang-php, loaded with the first scratchpad
// tab (spec 03 §12). The host owns the text: edits go out as `update:modelValue`, and a new `modelValue` replaces the
// document only when it differs from what the editor has, as an undo step of its own (Restore code, query-lens design
// §6.1, is undone with ⌘Z without the typing before it). Query-lens design §3.1 and §5.6 add the lens gutter of the
// run on screen and the lint's findings as diagnostics.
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
    /** The lens gutter's marks for the run on screen. */
    lensMarks?: readonly LensMark[];
    /** code.lint's findings for the current text. */
    findings?: readonly CodeLintFinding[];
  }>(),
  { classNames: () => [], errorLine: null, readOnly: false, lensMarks: () => [], findings: () => [] },
);
const emit = defineEmits<{ 'update:modelValue': [value: string] }>();
const { t } = useI18n();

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

/** A 1-based line and column as a document position, kept inside the document. */
function position(doc: Text, line: number, column: number): number {
  const at = doc.line(Math.min(Math.max(1, line), doc.lines));
  return Math.min(at.from + column - 1, at.to);
}

/** The findings as CodeMirror diagnostics: a danger is an error, a warning a warning, with the rule's text. */
function diagnostics(doc: Text, findings: readonly CodeLintFinding[]): Diagnostic[] {
  return findings.map((finding) => {
    const from = position(doc, finding.line, finding.column);
    return {
      from,
      to: Math.max(from, position(doc, finding.endLine, finding.endColumn)),
      severity: finding.severity === 'danger' ? 'error' : 'warning',
      message: t(`code.lint.${finding.rule}`),
    };
  });
}

function showFindings(findings: readonly CodeLintFinding[]): void {
  const current = view.value;
  if (current) current.dispatch(setDiagnostics(current.state, diagnostics(current.state.doc, findings)));
}

/** Moves the cursor to the start of a 1-based line, scrolls it into view and focuses the editor. */
function revealLine(line: number): void {
  const current = view.value;
  if (!current || line < 1 || line > current.state.doc.lines) return;
  const from = current.state.doc.line(line).from;
  current.dispatch({
    selection: EditorSelection.cursor(from),
    effects: EditorView.scrollIntoView(from, { y: 'center' }),
  });
  current.focus();
}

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
        // After the line numbers, beside the code: the count is the line's, not part of its number.
        lensGutter(),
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
  if (props.lensMarks.length > 0) view.value.dispatch({ effects: setLensMarks.of(props.lensMarks) });
  if (props.findings.length > 0) showFindings(props.findings);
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
    current.dispatch({
      changes: { from: 0, to: doc.length, insert: value },
      annotations: [fromHost.of(true), isolateHistory.of('full')],
    });
  },
);
watch(
  () => props.errorLine,
  (line) => view.value?.dispatch({ effects: setErrorLine.of(line) }),
);
watch(
  () => props.lensMarks,
  (marks) => view.value?.dispatch({ effects: setLensMarks.of(marks) }),
);
watch(() => props.findings, showFindings);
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

defineExpose({ focus: () => view.value?.focus(), revealLine });
</script>

<template>
  <div ref="host" class="h-full min-h-0" data-testid="code.editor" />
</template>
