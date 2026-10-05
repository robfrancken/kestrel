import { type ChangeSet, StateEffect, StateField, type EditorState, type Extension } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view';

import { sqlDialect } from './dialects';
import { StatementIndex } from './statement-index';

// WP 1.10 item 3: highlight the statement at the cursor (`--editor-current-statement`), recomputed after a short
// debounce and, on large documents, only near the edit (StatementIndex).

const DEBOUNCE_MS = 75;
/** How long one step of a build may run before yielding (spec 03 §12: under 50 ms per task). */
const BUILD_BUDGET_MS = 12;
/** How long a stalled build waits for the user to pause before its long step. */
const STALLED_WAIT_MS = 1000;

export interface StatementSpan {
  from: number;
  to: number;
}

const setCurrent = StateEffect.define<StatementSpan | null>();

const lineDecoration = Decoration.line({ class: 'cm-current-statement' });

interface Current {
  span: StatementSpan | null;
  decorations: DecorationSet;
}

const decorate = (state: EditorState, span: StatementSpan | null): DecorationSet => {
  if (!span) return Decoration.none;
  const first = state.doc.lineAt(span.from).number;
  const last = state.doc.lineAt(span.to).number;
  const ranges = [];
  for (let line = first; line <= last; line++) ranges.push(lineDecoration.range(state.doc.line(line).from));
  return Decoration.set(ranges);
};

const currentField = StateField.define<Current>({
  create: () => ({ span: null, decorations: Decoration.none }),
  update(value, tr) {
    let next = value;
    if (tr.docChanged && value.span) {
      const span = { from: tr.changes.mapPos(value.span.from, 1), to: tr.changes.mapPos(value.span.to, -1) };
      next = { span, decorations: value.decorations.map(tr.changes) };
    }
    for (const effect of tr.effects) {
      if (effect.is(setCurrent)) next = { span: effect.value, decorations: decorate(tr.state, effect.value) };
    }
    return next;
  },
  provide: (field) => EditorView.decorations.from(field, (value) => value.decorations),
});

class CurrentStatementPlugin {
  readonly index: StatementIndex;
  private pending: ChangeSet | null = null;
  private synced = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private buildTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly view: EditorView) {
    this.index = new StatementIndex(view.state.facet(sqlDialect));
    this.startIndex();
  }

  /** Indexes the document from scratch: in steps when it's large, otherwise on the next recompute. */
  private startIndex(): void {
    this.pending = null;
    const { doc } = this.view.state;
    if (this.index.isLarge(doc)) {
      this.index.startBuild(doc);
      this.synced = true;
      this.keepBuilding();
    } else {
      this.synced = false;
      this.schedule();
    }
  }

  /**
   * Runs a stepped build in slices, then recomputes. A stalled build (an unclosed quote: see
   * `StatementIndex.buildStep`) waits until the user pauses for its one long step.
   */
  private keepBuilding(): void {
    if (this.buildTimer !== null) clearTimeout(this.buildTimer);
    this.buildTimer = null;
    if (!this.index.building) return;
    const step = (): void => {
      this.buildTimer = null;
      if (this.index.stalled) this.index.finish();
      else if (!this.index.buildStep(BUILD_BUDGET_MS)) {
        this.buildTimer = setTimeout(step, this.index.stalled ? STALLED_WAIT_MS : 0);
        return;
      }
      this.schedule();
    };
    this.buildTimer = setTimeout(step, this.index.stalled ? STALLED_WAIT_MS : 0);
  }

  update(update: ViewUpdate): void {
    const dialect = update.state.facet(sqlDialect);
    if (dialect !== update.startState.facet(sqlDialect)) {
      this.index.setDialect(dialect);
      this.startIndex();
      return;
    }
    if (update.docChanged) {
      this.pending = this.pending ? this.pending.compose(update.changes) : update.changes;
    }
    if (update.docChanged || update.selectionSet) this.schedule();
  }

  private schedule(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.recompute();
    }, DEBOUNCE_MS);
  }

  /** Brings the index up to the current document. Cheap while a build runs: the build carries on from the edit. */
  syncIndex(): void {
    const changed = this.pending !== null || !this.synced;
    this.index.sync(this.view.state.doc, this.synced ? this.pending : null);
    this.pending = null;
    this.synced = true;
    // A build an edit started or restarted (it may have closed a stalled quote) carries on; with no edit, a
    // scheduled step stays as it is.
    if (this.index.building && (changed || this.buildTimer === null)) this.keepBuilding();
  }

  recompute(force = false): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.syncIndex();
    // A build in progress schedules this when it finishes; only a flush (a run event) waits for it.
    if (this.index.building && !force) return;
    const { state } = this.view;
    const found = this.index.statementAt(state.doc, state.selection.main.head);
    const span = found && { from: found.start, to: found.end };
    const current = state.field(currentField).span;
    if (span?.from === current?.from && span?.to === current?.to) return;
    this.view.dispatch({ effects: setCurrent.of(span) });
  }

  destroy(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    if (this.buildTimer !== null) clearTimeout(this.buildTimer);
  }
}

const currentPlugin = ViewPlugin.fromClass(CurrentStatementPlugin);

/** The highlighted statement's range, or null. */
export const currentStatementRange = (state: EditorState): StatementSpan | null =>
  state.field(currentField, false)?.span ?? null;

/** Recomputes now instead of after the debounce (run events need the exact statement). */
export function flushCurrentStatement(view: EditorView): void {
  view.plugin(currentPlugin)?.recompute(true);
}

/**
 * The statement at `offset` (sql-tools' `statementAt` rules), without waiting for a running build: exact after
 * `flushCurrentStatement`, otherwise read from around `offset` (see `StatementIndex.statementAtNow`).
 */
export function statementAtOffset(
  view: EditorView,
  offset: number,
): { start: number; end: number; text: string } | null {
  const plugin = view.plugin(currentPlugin);
  if (!plugin) return null;
  plugin.syncIndex();
  return plugin.index.statementAtNow(view.state.doc, offset);
}

export const currentStatement = (): Extension => [currentField, currentPlugin];
