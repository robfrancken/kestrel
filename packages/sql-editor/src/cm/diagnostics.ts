import { lintGutter, setDiagnostics, type Diagnostic } from '@codemirror/lint';
import type { EditorState, Extension, TransactionSpec } from '@codemirror/state';

import type { ErrorMarker } from '../api';

// WP 1.10 item 6: error markers from the host (the query feature maps a database error to a range). Rendered by
// @codemirror/lint: an underline, a gutter marker and the message on hover.

export const diagnosticsExtensions = (): Extension => lintGutter();

/** Markers as diagnostics, clamped to the document and at least one character wide so they always show. */
export function toDiagnostics(length: number, markers: readonly ErrorMarker[]): Diagnostic[] {
  return markers.map((marker) => {
    let from = Math.max(0, Math.min(marker.from, length));
    let to = Math.max(from, Math.min(marker.to, length));
    if (from === to) {
      if (to < length) to++;
      else if (from > 0) from--;
    }
    return { from, to, severity: 'error', message: marker.message };
  });
}

/** The transaction that shows `markers` (replacing any shown before). */
export const errorMarkersSpec = (state: EditorState, markers: readonly ErrorMarker[]): TransactionSpec =>
  setDiagnostics(state, toDiagnostics(state.doc.length, markers));
