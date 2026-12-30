import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import type { Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { tags } from '@lezer/highlight';

import type { EditorSettings } from '../types';

// WP 1.10 item 7: the editor's look, from ui-kit's tokens only (spec 03 §3). The tokens change with `.dark` on
// <html>, so one theme serves light and dark. Fonts come from the settings.

/** Spec 03 §3: the editor font when the user sets none, the ui-kit's mono stack (Geist Mono, design language §2.1). */
export const MONOSPACE = 'var(--suite-font-mono, ui-monospace, monospace)';

const fontFamily = (family: string): string =>
  family.trim() ? `${JSON.stringify(family.trim())}, monospace` : MONOSPACE;

/**
 * The highest alpha a selection or line background may have. The selection paints over the text and the active line
 * under it, so an opaque token (an imported theme's accent-soft, the high-contrast themes' line-faint) would hide the
 * selected glyphs or drown the syntax colours. The built-in values sit below it, so they show as they are.
 */
const MAX_ALPHA = 0.35;

/** A token's colour with its alpha capped at MAX_ALPHA (CSS relative colour syntax). */
const capped = (token: string): string =>
  // eslint-disable-next-line suite/no-raw-colors -- relative colour syntax over a token: no colour value of its own
  `rgb(from var(--${token}) r g b / min(alpha, ${MAX_ALPHA}))`;

export function editorTheme(
  settings: EditorSettings,
): ReturnType<typeof EditorView.theme> & { spec: object } {
  const spec = {
    '&': {
      height: '100%',
      color: 'var(--foreground)',
      backgroundColor: 'var(--background)',
      fontSize: `${settings.fontSize}px`,
    },
    '&.cm-focused': { outline: 'none' },
    '.cm-scroller': { fontFamily: fontFamily(settings.fontFamily), lineHeight: '1.5' },
    '.cm-content': { caretColor: 'var(--foreground)' },
    '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--foreground)' },
    '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, ::selection':
      { backgroundColor: capped('accent-soft') },
    // drawSelection() paints its layer at an inline z-index of -1, under the line backgrounds (the current statement,
    // the active line); !important lifts it above them and below the cursor layer (150), so a selection always shows.
    // CodeMirror listens for the mouse on the content and drops events aimed elsewhere, so the layer lets the pointer
    // through: a click on selected text must reach the text (to place the caret, pick a word or drag the selection).
    '.cm-selectionLayer': { zIndex: '1 !important', pointerEvents: 'none' },
    '.cm-gutters': {
      backgroundColor: 'var(--background)',
      color: 'var(--text-3)',
      border: 'none',
    },
    // The current line shows only while the editor has the focus, and the band takes its number too (calm-UI pass).
    '.cm-activeLineGutter': { backgroundColor: 'transparent' },
    '.cm-activeLine': { backgroundColor: 'transparent' },
    '&.cm-focused .cm-activeLineGutter': {
      backgroundColor: capped('line-faint'),
      color: 'var(--foreground)',
    },
    '&.cm-focused .cm-activeLine': { backgroundColor: capped('line-faint') },
    '.cm-current-statement, .cm-current-statement.cm-activeLine': {
      backgroundColor: 'var(--editor-current-statement)',
    },
    '.cm-matchingBracket, &.cm-focused .cm-matchingBracket': {
      backgroundColor: 'transparent',
      outline: '1px solid var(--accent-ring)',
    },
    '.cm-nonmatchingBracket': { color: 'var(--editor-error)' },
    // Other occurrences of the selected text: outlined, so they never read as part of the selection.
    '.cm-selectionMatch': { backgroundColor: 'transparent', outline: '1px solid var(--accent-ring)' },
    '.cm-searchMatch': { backgroundColor: 'var(--warning-soft)', outline: '1px solid var(--border)' },
    '.cm-searchMatch.cm-searchMatch-selected': {
      backgroundColor: 'var(--warning-soft)',
      outline: '1px solid var(--accent-ring)',
    },
    '.cm-lintRange-error': {
      backgroundImage: 'none',
      textDecoration: 'underline wavy var(--editor-error)',
      textUnderlineOffset: '3px',
    },
    '.cm-lint-marker-error': { content: 'none' },
    '.cm-gutter-lint .cm-gutterElement': { display: 'flex', alignItems: 'center', justifyContent: 'center' },
    '.cm-lint-marker': {
      width: '0.6em',
      height: '0.6em',
      borderRadius: '50%',
      backgroundColor: 'var(--editor-error)',
    },
    '.cm-diagnostic-error': { borderLeft: '3px solid var(--editor-error)' },
    '.cm-run-hint': {
      marginLeft: '1em',
      padding: '0 0.5em',
      border: '1px solid var(--input)',
      borderRadius: 'var(--suite-radius-control)',
      fontFamily: 'var(--suite-font-mono)',
      fontSize: '11px',
      color: 'var(--text-3)',
      backgroundColor: 'transparent',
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
    '.cm-completionMatchedText': { textDecoration: 'none', fontWeight: '600' },
  };
  return Object.assign(EditorView.theme(spec), { spec });
}

/** Syntax colours from the editor tokens. */
export const highlightStyle = HighlightStyle.define([
  {
    tag: [tags.keyword, tags.operatorKeyword, tags.modifier, tags.controlKeyword],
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
    tag: [tags.function(tags.variableName), tags.standard(tags.name), tags.typeName, tags.special(tags.name)],
    color: 'var(--editor-function)',
  },
  { tag: tags.invalid, color: 'var(--editor-error)' },
]);

export const themeExtensions = (settings: EditorSettings): Extension => [
  editorTheme(settings),
  syntaxHighlighting(highlightStyle),
];
