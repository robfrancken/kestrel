import { Facet } from '@codemirror/state';
import type { Command } from '@codemirror/view';

// WP 1.10 item 9: Shift+Alt+F (and the `format()` method) ask the host to format; it calls sql-tools' formatSql and
// sets the value, which keeps undo history.

/** Receives format requests (the component emits them as `format`). */
export const formatListener = Facet.define<() => void>();

export const requestFormat: Command = (view) => {
  const listeners = view.state.facet(formatListener);
  for (const listener of listeners) listener();
  return listeners.length > 0;
};
