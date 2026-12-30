import { RangeSet, StateEffect, StateField, type Extension, type Text } from '@codemirror/state';
import { EditorView, gutter, GutterMarker } from '@codemirror/view';

// The query lens in the editor's gutter (query-lens design §3.1 "Editor gutter"): every scratchpad line that ran
// queries shows how many, with a warning marker when one of them was slow or part of an N+1 group, and hovering it
// lists them. The marks belong to the run on screen: the host replaces them for each run, and an edit of a line drops
// that line's mark. Loaded with the editor only.

export interface LensMark {
  /** 1-based. */
  line: number;
  count: number;
  warn: boolean;
  /** The queries of the line, one per line of text: what hovering shows. */
  title: string;
}

/** The marks of the run on screen; an empty list clears them. */
export const setLensMarks = StateEffect.define<readonly LensMark[]>();

class LensMarker extends GutterMarker {
  constructor(readonly mark: LensMark) {
    super();
  }

  override eq(other: LensMarker): boolean {
    const a = this.mark;
    const b = other.mark;
    return a.line === b.line && a.count === b.count && a.warn === b.warn && a.title === b.title;
  }

  override toDOM(): Node {
    const marker = document.createElement('span');
    marker.className = this.mark.warn ? 'cm-code-lens cm-code-lens-warn' : 'cm-code-lens';
    marker.textContent = this.mark.warn ? `▲${this.mark.count}` : String(this.mark.count);
    marker.title = this.mark.title;
    marker.dataset['testid'] = `code.editor.lens.${this.mark.line}`;
    marker.dataset['warn'] = String(this.mark.warn);
    return marker;
  }
}

function build(doc: Text, marks: readonly LensMark[]): RangeSet<LensMarker> {
  const ranges = [...marks]
    .filter((mark) => mark.line >= 1 && mark.line <= doc.lines)
    .sort((a, b) => a.line - b.line)
    .map((mark) => new LensMarker(mark).range(doc.line(mark.line).from));
  return RangeSet.of(ranges);
}

const lensField = StateField.define<RangeSet<LensMarker>>({
  create: () => RangeSet.empty,
  update(marks, tr) {
    for (const effect of tr.effects) if (effect.is(setLensMarks)) return build(tr.state.doc, effect.value);
    if (!tr.docChanged) return marks;
    // The lines an edit touched lose their marks: what they ran is no longer what they say.
    const touched: Array<[number, number]> = [];
    tr.changes.iterChangedRanges((_fromA, _toA, fromB, toB) => {
      touched.push([tr.state.doc.lineAt(fromB).from, tr.state.doc.lineAt(toB).to]);
    });
    return marks.map(tr.changes).update({
      filter: (from) => !touched.some(([start, end]) => from >= start && from <= end),
    });
  },
});

const SPACER = new LensMarker({ line: 0, count: 99, warn: true, title: '' });

export const lensGutter = (): Extension => [
  lensField,
  gutter({
    class: 'cm-code-lensGutter',
    markers: (view) => view.state.field(lensField),
    initialSpacer: () => SPACER,
  }),
  EditorView.baseTheme({
    // A small pill, so the count never reads as part of the line number beside it (calm-UI pass, 2026-12-29).
    '.cm-code-lensGutter .cm-gutterElement': {
      padding: '0 6px 0 2px',
      fontSize: '10.5px',
      textAlign: 'left',
    },
    '.cm-code-lens': {
      display: 'inline-block',
      minWidth: '16px',
      padding: '0 5px',
      borderRadius: '999px',
      backgroundColor: 'var(--neutral-soft)',
      color: 'var(--text-2)',
      lineHeight: '16px',
      textAlign: 'center',
      cursor: 'default',
    },
    '.cm-code-lens-warn': { backgroundColor: 'var(--warning-soft)', color: 'var(--warning)' },
  }),
];
