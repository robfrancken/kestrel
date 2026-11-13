import { autocompletion, closeBrackets, closeCompletion, completionStatus } from '@codemirror/autocomplete';
import { history } from '@codemirror/commands';
import {
  bracketMatching,
  indentOnInput,
  indentUnit,
  syntaxHighlighting,
  defaultHighlightStyle,
} from '@codemirror/language';
import { highlightSelectionMatches, search } from '@codemirror/search';
import { EditorState, type Extension } from '@codemirror/state';
import {
  drawSelection,
  dropCursor,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  lineNumbers,
} from '@codemirror/view';
import type { SqlDialect } from '@suite/sql-tools';

import type { EditorSettings } from '../types';
import { sqlCompletionSource } from './completion/source';
import { diagnosticsExtensions } from './diagnostics';
import { dialectFor, sqlDialect } from './dialects';
import { snippetSource } from './snippets';
import { themeExtensions } from './theme';

// WP 1.10 item 2: the editing extensions every editor has. What depends on props lives in the functions below,
// each reconfigured through its own compartment.

export const baseExtensions = (): Extension => [
  highlightSpecialChars(),
  history(),
  drawSelection(),
  dropCursor(),
  // Multiple cursors: Mod+D (keymap.ts) and Alt-click (03 §7.2).
  EditorState.allowMultipleSelections.of(true),
  EditorView.clickAddsSelectionRange.of((event) => event.altKey),
  indentOnInput(),
  bracketMatching(),
  closeBrackets(),
  highlightActiveLine(),
  highlightSelectionMatches(),
  search({ top: true }),
  syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
];

export const dialectExtensions = (dialect: SqlDialect): Extension => [
  dialectFor(dialect).language,
  sqlDialect.of(dialect),
];

/**
 * CodeMirror closes the completion list on blur only once it shows. A request still on its way when the editor loses
 * the focus (Mod+Enter right after typing opens the values dialog) would open the list over an editor nobody is in,
 * where it stays and covers the text once the focus comes back. Closing it on blur drops the request too.
 */
const dropPendingCompletionOnBlur = EditorView.domEventHandlers({
  blur: (_event, view) => {
    if (completionStatus(view.state) === 'pending') closeCompletion(view);
  },
});

export const settingsExtensions = (settings: EditorSettings): Extension => [
  settings.lineNumbers ? [lineNumbers(), highlightActiveLineGutter()] : [],
  settings.wordWrap ? EditorView.lineWrapping : [],
  EditorState.tabSize.of(settings.tabSize),
  indentUnit.of(' '.repeat(Math.max(1, settings.tabSize))),
  settings.autocomplete
    ? [autocompletion({ override: [sqlCompletionSource, snippetSource] }), dropPendingCompletionOnBlur]
    : [],
  themeExtensions(settings),
];

/** A read-only view has no error-marker gutter: it would be an empty column beside the SQL (WP 3.6, UI-A). */
export const readOnlyExtensions = (readOnly: boolean): Extension => [
  EditorState.readOnly.of(readOnly),
  EditorView.editable.of(!readOnly),
  readOnly ? [] : diagnosticsExtensions(),
];
