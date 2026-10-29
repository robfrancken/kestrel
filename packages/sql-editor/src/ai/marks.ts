import { invertedEffects } from '@codemirror/commands';
import {
  RangeSet,
  RangeValue,
  StateEffect,
  StateField,
  type EditorState,
  type Extension,
  type Transaction,
} from '@codemirror/state';

// WP 5.17 (AI-8, plan §3.6): which text in the editor the AI wrote. A run that takes in any of it goes with origin
// `ai`, which asks before every write (plan §3.5). The marks are a seatbelt that follows the text through every edit,
// undo and redo; they live as long as the editor, so a restored tab has none (Q11).

/** A run of AI text. Neither end is inclusive: text typed just before or after it is the user's. */
class AiMark extends RangeValue {
  override startSide = 1;
  override endSide = -1;

  override eq(other: RangeValue): boolean {
    return other instanceof AiMark;
  }
}

const MARK = new AiMark();

/** Marks a range of the new document as AI text: Accept, a paste of copied AI text, undo and redo. */
export const addAiMark = StateEffect.define<{ from: number; to: number }>({
  map: ({ from, to }, mapping) => {
    const start = mapping.mapPos(from, 1);
    const end = mapping.mapPos(to, -1);
    return start < end ? { from: start, to: end } : undefined;
  },
});

/** True when a marked character lies in [from, to). */
function marked(marks: RangeSet<AiMark>, from: number, to: number): boolean {
  for (const cursor = marks.iter(from); cursor.value && cursor.from < to; cursor.next()) {
    if (cursor.to > from) return true;
  }
  return false;
}

/** A stretch [from, to) of the new document. */
type Span = [number, number];

/**
 * How a transaction marks the text it inserts. Mapping alone would stretch a mark over text that replaces its start
 * or end, and drop one that lies inside a replaced range, so text that replaces other text starts unmarked. Then:
 * - a change that isn't typing (Format, a host sync, find-and-replace, a paste) and replaces marked text marks what it
 *   inserts, so Accept, then Format, then Run still runs as AI text;
 * - a move (a drag, Alt+↑) deletes the text in one change and inserts it in another, so any marked text it deletes
 *   marks every insert;
 * - typing over marked text writes the user's text, and undo and redo bring marks back through their effects
 *   (`restoreMarks`).
 * Text inserted without replacing any follows the mapping: inside a mark it is marked, at either edge it isn't.
 */
function remarked(marks: RangeSet<AiMark>, tr: Transaction): { cleared: Span[]; added: Span[] } {
  const cleared: Span[] = [];
  const added: Span[] = [];
  if (marks.size === 0 || !tr.docChanged) return { cleared, added };
  const inserts: { span: Span; replacesAi: boolean }[] = [];
  let deletesAi = false;
  tr.changes.iterChanges((fromA, toA, fromB, toB) => {
    const replacesAi = marked(marks, fromA, toA);
    deletesAi ||= replacesAi;
    if (toB === fromB) return;
    if (toA > fromA) cleared.push([fromB, toB]);
    inserts.push({ span: [fromB, toB], replacesAi });
  });
  if (['input.type', 'undo', 'redo'].some((event) => tr.isUserEvent(event))) return { cleared, added };
  const moved = deletesAi && tr.isUserEvent('move');
  for (const { span, replacesAi } of inserts) if (replacesAi || moved) added.push(span);
  return { cleared, added };
}

/** The marks without the `cleared` spans and with the `added` ones, overlapping or touching ones merged. */
function rebuild(marks: RangeSet<AiMark>, cleared: Span[], added: Span[]): RangeSet<AiMark> {
  const spans = [...added];
  for (const cursor = marks.iter(); cursor.value; cursor.next()) {
    let pieces: Span[] = [[cursor.from, cursor.to]];
    for (const [from, to] of cleared) {
      pieces = pieces.flatMap(([start, end]) => {
        const kept: Span[] = [];
        if (start < Math.min(end, from)) kept.push([start, Math.min(end, from)]);
        if (Math.max(start, to) < end) kept.push([Math.max(start, to), end]);
        return kept;
      });
    }
    spans.push(...pieces);
  }
  spans.sort((a, b) => a[0] - b[0]);
  const merged: Span[] = [];
  for (const [from, to] of spans) {
    const last = merged.at(-1);
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else merged.push([from, to]);
  }
  return RangeSet.of(merged.map(([from, to]) => MARK.range(from, to)));
}

const aiMarks = StateField.define<RangeSet<AiMark>>({
  create: () => RangeSet.empty,
  update(marks, tr) {
    const { cleared, added } = remarked(marks, tr);
    for (const effect of tr.effects) {
      if (effect.is(addAiMark) && effect.value.from < effect.value.to)
        added.push([effect.value.from, effect.value.to]);
    }
    const mapped = marks.map(tr.changes);
    return cleared.length > 0 || added.length > 0 ? rebuild(mapped, cleared, added) : mapped;
  },
});

/** Undo puts the marks back on the text it restores; redo, on the text it takes back from undo. */
const restoreMarks = invertedEffects.of((tr) => {
  const restored: StateEffect<{ from: number; to: number }>[] = [];
  tr.changes.iterChangedRanges((fromA, toA) => {
    for (const [from, to] of marksIn(tr.startState, fromA, toA))
      restored.push(addAiMark.of({ from: fromA + from, to: fromA + to }));
  });
  return restored;
});

export const aiMarksExtension = (): Extension => [aiMarks, restoreMarks];

/** True when any character in the range (either way round) is AI text. */
export function aiTextIn(state: EditorState, from: number, to: number): boolean {
  const marks = state.field(aiMarks, false);
  return !!marks && marked(marks, Math.min(from, to), Math.max(from, to));
}

/** The marks within [from, to), clipped to it, as offsets from `from`. */
export function marksIn(state: EditorState, from: number, to: number): [number, number][] {
  const found: [number, number][] = [];
  state.field(aiMarks, false)?.between(from, to, (markFrom, markTo) => {
    const start = Math.max(markFrom, from);
    const end = Math.min(markTo, to);
    if (start < end) found.push([start - from, end - from]);
  });
  return found;
}
