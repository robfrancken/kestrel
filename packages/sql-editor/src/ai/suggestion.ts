import { isolateHistory } from '@codemirror/commands';
import {
  Prec,
  StateEffect,
  StateField,
  type EditorState,
  type Extension,
  type Range,
} from '@codemirror/state';
import {
  Decoration,
  EditorView,
  keymap,
  runScopeHandlers,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view';
import { diffLines } from '@suite/ui-kit/line-diff';

import type { EditorSuggestion, SuggestionChoice } from '../api';
import { isMac } from '../cm/platform';
import { addAiMark } from './marks';

// WP 5.17 (AI-6, plan §3.6): an AI suggestion shown in place. 'insert' shows the text below the line; 'diff' strikes
// the lines it deletes and shows the added ones below, with ui-kit's Myers line diff, so @codemirror/merge stays out
// of the editor's chunk. The user accepts (Tab), rejects (Escape) or asks again (Mod+L). Accept only inserts.

const show = StateEffect.define<EditorSuggestion>();

/** Ends the suggestion with the user's choice. */
const settle = StateEffect.define<SuggestionChoice>();

const deleted = Decoration.mark({ class: 'cm-ai-deleted' });

const ACTIONS: { choice: SuggestionChoice; label: string; keys: string }[] = [
  { choice: 'accept', label: 'Accept', keys: 'Tab' },
  { choice: 'reject', label: 'Reject', keys: 'Escape' },
  { choice: 'retry', label: 'Retry', keys: isMac ? 'Meta+L' : 'Control+L' },
];

/** The box below the suggestion's last line: the text it adds, then Accept, Reject and Retry. */
class SuggestionWidget extends WidgetType {
  constructor(private readonly added: string) {
    super();
  }

  override eq(other: SuggestionWidget): boolean {
    return other.added === this.added;
  }

  toDOM(view: EditorView): HTMLElement {
    const box = document.createElement('div');
    box.className = 'cm-ai-suggestion';
    box.dataset.testid = 'sql-editor.suggestion';
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', view.state.phrase('AI suggestion'));
    if (this.added) {
      const added = document.createElement('div');
      added.className = 'cm-ai-added';
      // Text only: the model's output never renders as HTML.
      added.textContent = this.added;
      box.append(added);
    }
    const actions = document.createElement('div');
    actions.className = 'cm-ai-actions';
    for (const { choice, label, keys } of ACTIONS) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = `cm-ai-${choice}`;
      button.dataset.testid = `sql-editor.suggestion.${choice}`;
      button.textContent = view.state.phrase(label);
      button.setAttribute('aria-keyshortcuts', keys);
      // The editor keeps the focus, so the keys still answer after a click.
      button.addEventListener('mousedown', (event) => event.preventDefault());
      button.addEventListener('click', () => choose(view, choice));
      actions.append(button);
    }
    box.append(actions);
    return box;
  }
}

function decorations(state: EditorState, shown: EditorSuggestion | null): DecorationSet {
  if (!shown) return Decoration.none;
  const { from, to, text, mode } = shown;
  const ranges: Range<Decoration>[] = [];
  let added = text;
  if (mode === 'diff') {
    const lines: string[] = [];
    let pos = from;
    for (const { op, text: line } of diffLines(state.sliceDoc(from, to), text)) {
      if (op === 'add') {
        lines.push(line);
        continue;
      }
      if (op === 'del' && line) ranges.push(deleted.range(pos, pos + line.length));
      pos += line.length + 1;
    }
    added = lines.join('\n');
  }
  const below = state.doc.lineAt(Math.max(from, to - 1)).to;
  ranges.push(Decoration.widget({ widget: new SuggestionWidget(added), block: true, side: 1 }).range(below));
  return Decoration.set(ranges, true);
}

const suggestion = StateField.define<EditorSuggestion | null>({
  create: () => null,
  update(value, tr) {
    // An edit ends it (what it would replace may have changed), and so does the editor turning read-only.
    let next = tr.docChanged || tr.state.readOnly ? null : value;
    for (const effect of tr.effects) {
      if (effect.is(show)) next = effect.value;
      else if (effect.is(settle)) next = null;
    }
    return next;
  },
  provide: (field) =>
    EditorView.decorations.compute([field], (state) => decorations(state, state.field(field))),
});

/** True while a suggestion shows: the editor runs nothing then, so a half-reviewed state can't run. */
export const suggestionShowing = (state: EditorState): boolean => !!state.field(suggestion, false);

/** Holds the promise of the suggestion showing, and settles it when the suggestion ends. */
const answer = ViewPlugin.fromClass(
  class {
    resolve: ((choice: SuggestionChoice) => void) | null = null;

    update(update: ViewUpdate): void {
      for (const tr of update.transactions) {
        for (const effect of tr.effects) if (effect.is(settle)) this.settle(effect.value);
      }
      if (!update.state.field(suggestion)) this.settle('reject');
    }

    settle(choice: SuggestionChoice): void {
      const resolve = this.resolve;
      this.resolve = null;
      resolve?.(choice);
    }

    destroy(): void {
      this.settle('reject');
    }
  },
);

/** Answers the suggestion showing. Accept replaces its range in one undo step and marks the text as AI text. */
function choose(view: EditorView, choice: SuggestionChoice): boolean {
  const shown = view.state.field(suggestion, false);
  if (!shown) return false;
  if (choice !== 'accept') {
    view.dispatch({ effects: settle.of(choice) });
    return true;
  }
  const end = shown.from + shown.text.length;
  view.dispatch({
    changes: { from: shown.from, to: shown.to, insert: shown.text },
    selection: { anchor: end },
    effects: [settle.of('accept'), addAiMark.of({ from: shown.from, to: end })],
    annotations: isolateHistory.of('full'),
    scrollIntoView: true,
  });
  return true;
}

/** Shows a suggestion over [from, to], clamped to the document; a new one rejects the one showing. */
export function showSuggestion(view: EditorView, spec: EditorSuggestion): Promise<SuggestionChoice> {
  const pending = view.plugin(answer);
  if (!pending || view.state.readOnly) return Promise.resolve('reject');
  pending.settle('reject');
  const clamp = (offset: number): number => Math.max(0, Math.min(offset, view.state.doc.length));
  const from = Math.min(clamp(spec.from), clamp(spec.to));
  const to = Math.max(clamp(spec.from), clamp(spec.to));
  // Line breaks as the document has them, so the inserted text is exactly `text` long.
  const text = view.state.toText(spec.text).toString();
  return new Promise((resolve) => {
    pending.resolve = resolve;
    view.dispatch({
      effects: [
        show.of({ from, to, text, mode: spec.mode }),
        EditorView.scrollIntoView(to, { y: 'nearest' }),
      ],
    });
  });
}

/** The keys that answer a suggestion, in a scope of their own: they run only while one shows. */
const SCOPE = 'sql-editor-suggestion';

const answerKeys = keymap.of([
  { key: 'Tab', run: (view) => choose(view, 'accept'), scope: SCOPE },
  { key: 'Escape', run: (view) => choose(view, 'reject'), scope: SCOPE },
  { key: 'Mod-l', run: (view) => choose(view, 'retry'), scope: SCOPE },
]);

const theme = EditorView.baseTheme({
  '.cm-ai-deleted': { textDecoration: 'line-through', backgroundColor: 'var(--danger-soft)' },
  '.cm-ai-suggestion': {
    margin: '2px 0 6px',
    padding: '6px 8px',
    border: '1px solid var(--accent-ring)',
    borderRadius: 'var(--suite-radius-control)',
    backgroundColor: 'var(--background)',
  },
  '.cm-ai-added': {
    whiteSpace: 'pre',
    overflowX: 'auto',
    padding: '0 4px',
    backgroundColor: 'var(--success-soft)',
  },
  '.cm-ai-actions': {
    display: 'flex',
    gap: '6px',
    marginTop: '6px',
    fontFamily: 'var(--suite-font-ui)',
    fontSize: 'var(--text-xs)',
  },
  '.cm-ai-actions button': {
    font: 'inherit',
    padding: '2px 8px',
    cursor: 'pointer',
    color: 'var(--foreground)',
    backgroundColor: 'var(--secondary)',
    border: '1px solid var(--border)',
    borderRadius: 'var(--suite-radius-control)',
  },
  '.cm-ai-actions button:focus-visible': { outline: '2px solid var(--ring)', outlineOffset: '1px' },
  '.cm-ai-actions .cm-ai-accept': {
    color: 'var(--primary-foreground)',
    backgroundColor: 'var(--primary)',
    borderColor: 'var(--primary)',
  },
});

/**
 * The suggestion's state, widget, keys and look. While one shows, its keys go ahead of every other key handler, Vim's
 * included: SqlEditorImpl adds this before the key-bindings compartment, and both are at the highest precedence.
 */
export const suggestionExtension = (): Extension => [
  suggestion,
  answer,
  answerKeys,
  Prec.highest(
    EditorView.domEventHandlers({
      keydown: (event, view) => suggestionShowing(view.state) && runScopeHandlers(view, event, SCOPE),
    }),
  ),
  theme,
];
