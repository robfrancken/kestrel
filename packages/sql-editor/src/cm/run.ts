import { Facet, StateEffect, StateField, type Extension } from '@codemirror/state';
import { Decoration, EditorView, WidgetType, type Command, type DecorationSet } from '@codemirror/view';

import { suggestionShowing } from '../ai/suggestion';
import type { RunEvent } from '../api';
import { flushCurrentStatement, statementAtOffset } from './current-statement';

// WP 1.10 item 4: run events. Mod+Enter runs the selection or the statement at the cursor, Mod+Shift+Enter the whole
// document. The editor only emits; the query feature (2.3) runs. Offsets are UTF-16 document positions, which is
// what CodeMirror and sql-tools both use.

/** Receives run events (the component emits them as `run`). */
export const runListener = Facet.define<(event: RunEvent) => void>();

/** The "nothing to run here" hint text, supplied by the host so it can be localized. */
export const runHintText = Facet.define<string, string>({
  combine: (values) => values[0] ?? 'No statement at the cursor',
});

const HINT_MS = 3000;

const showHint = StateEffect.define<number | null>();

class HintWidget extends WidgetType {
  constructor(private readonly text: string) {
    super();
  }

  override eq(other: HintWidget): boolean {
    return other.text === this.text;
  }

  toDOM(): HTMLElement {
    const span = document.createElement('span');
    span.className = 'cm-run-hint';
    span.setAttribute('role', 'status');
    span.textContent = this.text;
    return span;
  }
}

const hintField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    let next = tr.docChanged || tr.selection ? Decoration.none : value;
    for (const effect of tr.effects) {
      if (!effect.is(showHint)) continue;
      next =
        effect.value === null
          ? Decoration.none
          : Decoration.set(
              Decoration.widget({ widget: new HintWidget(tr.state.facet(runHintText)), side: 1 }).range(
                effect.value,
              ),
            );
    }
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

function emitRun(view: EditorView, event: RunEvent): void {
  for (const listener of view.state.facet(runListener)) listener(event);
}

/** Mod+Enter: the selection when there is one, otherwise the statement at the cursor (or a hint). */
export const runStatement: Command = (view) => {
  // WP 5.17: nothing runs while an AI suggestion shows, so a half-reviewed state can't.
  if (suggestionShowing(view.state)) return true;
  const { from, to, head } = view.state.selection.main;
  if (from !== to) {
    emitRun(view, { mode: 'selection', sql: view.state.sliceDoc(from, to), sqlOffset: from });
    return true;
  }
  flushCurrentStatement(view);
  const statement = statementAtOffset(view, head);
  if (statement) {
    emitRun(view, { mode: 'statement', sql: statement.text, sqlOffset: statement.start });
    return true;
  }
  view.dispatch({ effects: showHint.of(head) });
  setTimeout(() => {
    if (view.dom.isConnected && view.state.field(hintField, false)?.size) {
      view.dispatch({ effects: showHint.of(null) });
    }
  }, HINT_MS);
  return true;
};

/** Mod+Shift+Enter: the whole document. */
export const runAll: Command = (view) => {
  if (suggestionShowing(view.state)) return true;
  emitRun(view, { mode: 'all', sql: view.state.doc.toString(), sqlOffset: 0 });
  return true;
};

export const runExtensions = (): Extension => [hintField];
