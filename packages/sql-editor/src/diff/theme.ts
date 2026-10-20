import { EditorView } from '@codemirror/view';

// WP 5.12: how <SqlDiffView> marks differences, from ui-kit's tokens only (spec 03 §3), over @codemirror/merge's own
// colours. Both sides use the same marks: the two texts are compared, not ordered (a schema diff's source isn't
// "newer" than its target), so red and green would claim a direction that isn't there. A changed run also has a
// gutter bar and an underline under the changed text, so it never shows by colour alone.
const spec = {
  '&.cm-merge-a .cm-changedLine, &.cm-merge-b .cm-changedLine': { backgroundColor: 'var(--warning-soft)' },
  '&.cm-merge-a .cm-changedText, &.cm-merge-b .cm-changedText': {
    background: 'linear-gradient(var(--warning), var(--warning)) bottom / 100% 2px no-repeat',
  },
  '&.cm-merge-a .cm-changedLineGutter, &.cm-merge-b .cm-changedLineGutter': { background: 'var(--warning)' },
  '.cm-collapsedLines': {
    color: 'var(--text-3)',
    background: 'var(--line-faint)',
    fontFamily: 'var(--suite-font-mono)',
    fontSize: '11px',
  },
  // A rule between the two sides.
  '&.cm-merge-b': { borderInlineStart: '1px solid var(--border)' },
};

export const diffTheme = Object.assign(EditorView.theme(spec), { spec });
