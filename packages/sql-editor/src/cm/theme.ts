import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import type { Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { tags } from '@lezer/highlight';

import type { EditorSettings } from '../types';

// WP 1.10 item 7: the editor's look, from ui-kit's tokens only (spec 03 §3). The tokens change with `.dark` on
// <html>, so one theme serves light and dark. Fonts come from the settings.

/** Spec 03 §3: the grid and editor font when the user sets none. */
export const MONOSPACE =
  'ui-monospace, "SF Mono", "Cascadia Mono", Consolas, "DejaVu Sans Mono", "Liberation Mono", monospace';

const fontFamily = (family: string): string =>
  family.trim() ? `${JSON.stringify(family.trim())}, monospace` : MONOSPACE;

const subtle = (token: string, percent: number): string =>
  `color-mix(in oklab, var(${token}) ${percent}%, transparent)`;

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
      { backgroundColor: subtle('--ring', 35) },
    '.cm-gutters': {
      backgroundColor: 'var(--background)',
      color: 'var(--muted-foreground)',
      borderRight: '1px solid var(--border)',
    },
    '.cm-activeLineGutter': { backgroundColor: 'var(--muted)', color: 'var(--foreground)' },
    '.cm-activeLine': { backgroundColor: subtle('--muted', 50) },
    '.cm-current-statement, .cm-current-statement.cm-activeLine': {
      backgroundColor: 'var(--editor-current-statement)',
    },
    '.cm-matchingBracket, &.cm-focused .cm-matchingBracket': {
      backgroundColor: subtle('--ring', 30),
      outline: '1px solid var(--ring)',
    },
    '.cm-nonmatchingBracket': { color: 'var(--editor-error)' },
    '.cm-selectionMatch': { backgroundColor: subtle('--ring', 20) },
    '.cm-searchMatch': { backgroundColor: subtle('--editor-function', 25), outline: '1px solid var(--ring)' },
    '.cm-searchMatch.cm-searchMatch-selected': { backgroundColor: subtle('--editor-function', 45) },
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
      borderRadius: '4px',
      fontFamily: 'system-ui, sans-serif',
      fontSize: '0.85em',
      color: 'var(--muted-foreground)',
      backgroundColor: 'var(--muted)',
    },
    '.cm-panels': {
      backgroundColor: 'var(--background)',
      color: 'var(--foreground)',
      borderColor: 'var(--border)',
    },
    '.cm-panels.cm-panels-top': { borderBottom: '1px solid var(--border)' },
    '.cm-panel input, .cm-panel button, .cm-textfield, .cm-button': {
      color: 'var(--foreground)',
      backgroundColor: 'var(--background)',
      backgroundImage: 'none',
      border: '1px solid var(--input)',
      borderRadius: '4px',
    },
    '.cm-tooltip': {
      color: 'var(--popover-foreground)',
      backgroundColor: 'var(--popover)',
      border: '1px solid var(--border)',
      borderRadius: '6px',
    },
    '.cm-tooltip-autocomplete > ul > li[aria-selected]': {
      color: 'var(--accent-foreground)',
      backgroundColor: 'var(--accent)',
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
