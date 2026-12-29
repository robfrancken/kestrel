import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
} from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { php } from '@codemirror/lang-php';
import {
  bracketMatching,
  defaultHighlightStyle,
  HighlightStyle,
  indentOnInput,
  indentUnit,
  syntaxHighlighting,
} from '@codemirror/language';
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search';
import { EditorState, StateEffect, StateField, type Extension } from '@codemirror/state';
import {
  Decoration,
  drawSelection,
  dropCursor,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  type DecorationSet,
} from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { dropPendingCompletionOnBlur } from '@suite/sql-editor/completion-blur';

import { phpCompletionSource } from '#app/applets/code/features/workbench/composables/completions';

// The PHP editor's CodeMirror setup (run-code design §6 "Editor"), loaded with the editor only. Its look comes from the
// same editor tokens as the SQL editor's (spec 03 §3), so every theme restyles both.

/** The `editor.*` settings the editor follows. */
export interface PhpEditorSettings {
  /** '' = the system monospace. */
  fontFamily: string;
  fontSize: number;
  tabSize: number;
  lineNumbers: boolean;
  wordWrap: boolean;
  autocomplete: boolean;
}

/** ⌘↵ and ⌘. are the workbench's commands (Run, Cancel), so the editor leaves those keys to the app. */
const APP_KEYS = new Set(['Mod-Enter', 'Mod-.']);

export const baseExtensions = (): Extension => [
  // The text is in the tab order, editable or read-only, so the keyboard reaches and scrolls it (axe
  // scrollable-region-focusable: a contenteditable alone doesn't count).
  EditorView.contentAttributes.of({ tabindex: '0' }),
  highlightSpecialChars(),
  history(),
  drawSelection(),
  dropCursor(),
  EditorState.allowMultipleSelections.of(true),
  indentOnInput(),
  bracketMatching(),
  closeBrackets(),
  highlightActiveLine(),
  highlightSelectionMatches(),
  search({ top: true }),
  php({ plain: true }),
  syntaxHighlighting(highlightStyle),
  syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
  keymap.of(
    [
      ...closeBracketsKeymap,
      ...defaultKeymap,
      ...searchKeymap,
      ...historyKeymap,
      ...completionKeymap,
      indentWithTab,
    ]
      // Escape-then-Tab leaves the editor (CodeMirror's own tab-focus escape), so indentWithTab traps no one.
      .filter((binding) => !APP_KEYS.has(binding.key ?? '') && !APP_KEYS.has(binding.mac ?? '')),
  ),
  errorLineField,
];

export const settingsExtensions = (
  settings: PhpEditorSettings,
  classNames: () => readonly string[],
): Extension => [
  settings.lineNumbers ? [lineNumbers(), highlightActiveLineGutter()] : [],
  settings.wordWrap ? EditorView.lineWrapping : [],
  EditorState.tabSize.of(settings.tabSize),
  indentUnit.of(' '.repeat(Math.max(1, settings.tabSize))),
  // As in the SQL editor (#784): Run right after typing takes the focus while a request is on its way; drop it, so the
  // list doesn't open over an editor nobody is in.
  settings.autocomplete
    ? [autocompletion({ override: [phpCompletionSource(classNames)] }), dropPendingCompletionOnBlur]
    : [],
  editorTheme(settings),
];

export const readOnlyExtensions = (readOnly: boolean): Extension => [
  EditorState.readOnly.of(readOnly),
  EditorView.editable.of(!readOnly),
];

// The line an exception came from (run-code design §6): marked until the next edit, or until the host clears it.

/** 1-based line to mark, or null to clear. */
export const setErrorLine = StateEffect.define<number | null>();

const errorLine = Decoration.line({
  attributes: { class: 'cm-code-errorLine', 'data-testid': 'code.editor.errorLine' },
});

const errorLineField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(marks, tr) {
    for (const effect of tr.effects)
      if (effect.is(setErrorLine)) {
        const line = effect.value;
        return line === null || line < 1 || line > tr.state.doc.lines
          ? Decoration.none
          : Decoration.set([errorLine.range(tr.state.doc.line(line).from)]);
      }
    return tr.docChanged ? Decoration.none : marks;
  },
  provide: (field) => EditorView.decorations.from(field),
});

/** Spec 03 §3: the editor font when the user sets none. */
const MONOSPACE = 'var(--suite-font-mono, ui-monospace, monospace)';

function editorTheme(settings: PhpEditorSettings): Extension {
  const family = settings.fontFamily.trim();
  return EditorView.theme({
    '&': {
      height: '100%',
      color: 'var(--foreground)',
      backgroundColor: 'var(--background)',
      fontSize: `${settings.fontSize}px`,
    },
    '&.cm-focused': { outline: 'none' },
    '.cm-scroller': {
      fontFamily: family ? `${JSON.stringify(family)}, monospace` : MONOSPACE,
      lineHeight: '1.5',
    },
    '.cm-content': { caretColor: 'var(--foreground)' },
    '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--foreground)' },
    '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, ::selection':
      { backgroundColor: 'var(--accent-soft)' },
    '.cm-selectionLayer': { zIndex: '1 !important', pointerEvents: 'none' },
    '.cm-gutters': { backgroundColor: 'var(--background)', color: 'var(--text-3)', border: 'none' },
    // The current line shows only while the editor has the focus, and the band takes its number too (calm-UI pass).
    '.cm-activeLineGutter': { backgroundColor: 'transparent' },
    '.cm-activeLine': { backgroundColor: 'transparent' },
    '&.cm-focused .cm-activeLineGutter': { backgroundColor: 'var(--line-faint)', color: 'var(--foreground)' },
    '&.cm-focused .cm-activeLine': { backgroundColor: 'var(--line-faint)' },
    '.cm-matchingBracket, &.cm-focused .cm-matchingBracket': {
      backgroundColor: 'transparent',
      outline: '1px solid var(--accent-ring)',
    },
    '.cm-selectionMatch': { backgroundColor: 'transparent', outline: '1px solid var(--accent-ring)' },
    '.cm-searchMatch': { backgroundColor: 'var(--warning-soft)', outline: '1px solid var(--border)' },
    '.cm-code-errorLine, .cm-code-errorLine.cm-activeLine': {
      backgroundColor: 'var(--danger-soft)',
      boxShadow: 'inset 2px 0 0 var(--editor-error)',
    },
    '.cm-panels': {
      backgroundColor: 'var(--background)',
      color: 'var(--foreground)',
      borderColor: 'var(--border)',
    },
    '.cm-panels.cm-panels-top': { borderBottom: '1px solid var(--border)' },
    '.cm-panel input, .cm-panel button, .cm-textfield, .cm-button': {
      color: 'var(--foreground)',
      backgroundColor: 'var(--card)',
      backgroundImage: 'none',
      border: '1px solid var(--input)',
      borderRadius: 'var(--suite-radius-control)',
    },
    '.cm-tooltip': {
      color: 'var(--popover-foreground)',
      backgroundColor: 'var(--popover)',
      border: '1px solid var(--border)',
      borderRadius: 'var(--suite-radius-card)',
    },
    '.cm-tooltip-autocomplete > ul > li[aria-selected]': {
      color: 'var(--foreground)',
      backgroundColor: 'var(--accent-soft)',
      outline: '1px solid var(--accent-ring)',
    },
    '.cm-completionDetail': { color: 'var(--muted-foreground)' },
  });
}

/** Syntax colours from the editor tokens. */
const highlightStyle = HighlightStyle.define([
  {
    tag: [tags.keyword, tags.operatorKeyword, tags.modifier, tags.controlKeyword, tags.definitionKeyword],
    color: 'var(--editor-keyword)',
  },
  { tag: [tags.string, tags.special(tags.string), tags.regexp], color: 'var(--editor-string)' },
  { tag: [tags.number, tags.bool, tags.null, tags.atom], color: 'var(--editor-number)' },
  {
    tag: [tags.comment, tags.lineComment, tags.blockComment],
    color: 'var(--editor-comment)',
    fontStyle: 'italic',
  },
  { tag: [tags.operator, tags.punctuation, tags.bracket], color: 'var(--editor-operator)' },
  {
    tag: [tags.function(tags.variableName), tags.standard(tags.name), tags.typeName, tags.className],
    color: 'var(--editor-function)',
  },
  { tag: tags.invalid, color: 'var(--editor-error)' },
]);
