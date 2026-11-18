import { EditorState, type Extension, type StateEffect } from '@codemirror/state';
import { EditorView, ViewPlugin } from '@codemirror/view';

import { addAiMark, marksIn } from './marks';

// WP 5.17 (plan §3.6, optional): a copy or cut of AI text also writes a private clipboard flavour, the marks as offsets
// into the copied text. A paste in any of the app's editors whose clipboard carries it, and whose plain text still
// matches, marks those ranges again. Pasted anywhere else, or edited outside the app, the text loses the flavour and
// runs with the editor's rule. A crafted flavour can only mark more text as AI text, which asks more, never less.

const FLAVOUR = 'application/x-suite-ai-marks';

interface Copied {
  text: string;
  marks: [number, number][];
}

/**
 * What CodeMirror's copy takes (its `copiedRange`): the selected ranges joined by line breaks or, with nothing
 * selected, each cursor's line. With the marks in it as offsets into that text.
 */
function copied(state: EditorState): Copied {
  const ranges: { from: number; to: number }[] = state.selection.ranges.filter((range) => !range.empty);
  if (ranges.length === 0) {
    let upto = -1;
    for (const { from } of state.selection.ranges) {
      const line = state.doc.lineAt(from);
      if (line.number > upto) ranges.push(line);
      upto = line.number;
    }
  }
  let text = '';
  const marks: [number, number][] = [];
  ranges.forEach(({ from, to }, i) => {
    if (i > 0) text += state.lineBreak;
    for (const [start, end] of marksIn(state, from, to)) marks.push([text.length + start, text.length + end]);
    text += state.sliceDoc(from, to);
  });
  return { text, marks };
}

/** The flavour's marks when it is well formed and its text is the plain text being pasted. */
function readFlavour(data: DataTransfer | null): Copied | null {
  const raw = data?.getData(FLAVOUR);
  if (!data || !raw) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null) return null;
  const { text, marks } = value as Partial<Record<keyof Copied, unknown>>;
  if (typeof text !== 'string' || text !== data.getData('text/plain') || !Array.isArray(marks)) return null;
  const valid = marks.every(
    (mark): mark is [number, number] =>
      Array.isArray(mark) &&
      mark.length === 2 &&
      Number.isInteger(mark[0]) &&
      Number.isInteger(mark[1]) &&
      0 <= mark[0] &&
      mark[0] < mark[1] &&
      mark[1] <= text.length,
  );
  return valid ? { text, marks } : null;
}

/**
 * Copy and cut: the selection is read before CodeMirror's own handler (which deletes a cut and clears the clipboard
 * data), and the flavour written after it, beside the plain text it wrote, if that is the text read.
 */
const writeFlavour = ViewPlugin.define((view) => {
  let pending: Copied | null = null;
  const before = (event: Event): void => {
    pending =
      event.target instanceof Node && view.contentDOM.contains(event.target) ? copied(view.state) : null;
  };
  const after = (event: Event): void => {
    const data = event instanceof ClipboardEvent ? event.clipboardData : null;
    if (pending && pending.marks.length > 0 && data?.getData('text/plain') === pending.text)
      data.setData(FLAVOUR, JSON.stringify(pending));
    pending = null;
  };
  for (const type of ['copy', 'cut']) {
    view.dom.addEventListener(type, before, true);
    view.dom.addEventListener(type, after);
  }
  return {
    destroy: () => {
      for (const type of ['copy', 'cut']) {
        view.dom.removeEventListener(type, before, true);
        view.dom.removeEventListener(type, after);
      }
    },
  };
});

/**
 * Paste: the flavour is read before CodeMirror's own handler, which pastes in a transaction of its own right after;
 * the marks join that transaction wherever it inserted the text (at each cursor, or before each line for a line copy).
 */
function readOnPaste(): Extension {
  let pasting: Copied | null = null;
  return [
    EditorView.domEventHandlers({
      paste: (event) => {
        pasting = readFlavour(event.clipboardData);
        return false;
      },
    }),
    EditorState.transactionExtender.of((tr) => {
      const flavour = pasting;
      pasting = null;
      if (!flavour || !tr.isUserEvent('input.paste')) return null;
      const effects: StateEffect<{ from: number; to: number }>[] = [];
      tr.changes.iterChanges((_fromA, _toA, fromB, _toB, inserted) => {
        if (inserted.sliceString(0, flavour.text.length) !== flavour.text) return;
        for (const [from, to] of flavour.marks)
          effects.push(addAiMark.of({ from: fromB + from, to: fromB + to }));
      });
      return { effects };
    }),
  ];
}

export const aiClipboard = (): Extension => [writeFlavour, readOnPaste()];
