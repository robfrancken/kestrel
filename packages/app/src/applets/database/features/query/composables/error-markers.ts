import type { ErrorMarker } from '@suite/sql-editor';

import type { StatementMessage } from './run-events';

// Editor error markers (WP 2.3 item 5, SQL-6). An error with a position marks the word there (positions are already
// in editor coordinates, spec 02 §3). A marker clears when its region is edited; markers after an edit move with it.

const WORD = /[\w$"`.]/;

/** The end of the word starting at `from` (at least one character). */
function wordEnd(text: string, from: number): number {
  let end = from;
  while (end < text.length && WORD.test(text.charAt(end))) end++;
  return Math.max(end, Math.min(from + 1, text.length));
}

/** A marker on the word at `offset`, or null when the offset is outside the text. */
export function markerAt(text: string, offset: number, message: string): ErrorMarker | null {
  if (offset < 0 || offset > text.length) return null;
  return { from: offset, to: wordEnd(text, offset), message };
}

export function markersFromMessages(messages: readonly StatementMessage[], text: string): ErrorMarker[] {
  const markers: ErrorMarker[] = [];
  for (const m of messages) {
    const offset = m.error?.position?.offset;
    const marker = m.error && offset !== undefined ? markerAt(text, offset, m.error.message) : null;
    if (marker) markers.push(marker);
  }
  return markers;
}

/** Markers after `before` became `after`: the edited region's markers go, later ones shift. */
export function updateMarkers(markers: readonly ErrorMarker[], before: string, after: string): ErrorMarker[] {
  if (markers.length === 0 || before === after) return [...markers];
  let start = 0;
  const max = Math.min(before.length, after.length);
  while (start < max && before.charCodeAt(start) === after.charCodeAt(start)) start++;
  let tail = 0;
  while (
    tail < max - start &&
    before.charCodeAt(before.length - 1 - tail) === after.charCodeAt(after.length - 1 - tail)
  )
    tail++;
  const editEnd = before.length - tail;
  const delta = after.length - before.length;
  const kept: ErrorMarker[] = [];
  for (const marker of markers) {
    if (marker.to < start) kept.push(marker);
    else if (marker.from > editEnd)
      kept.push({ ...marker, from: marker.from + delta, to: marker.to + delta });
    // Otherwise the edit touched the marker's region: it clears.
  }
  return kept;
}
