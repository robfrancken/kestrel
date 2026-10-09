import { MIN_COLUMN_WIDTH } from '../columns';

// Autosize (WP 1.9 item 3): double-clicking the resize handle fits the column to its header and a sample of the
// visible rows' text, within bounds.

export const MAX_AUTOSIZE_WIDTH = 600;
/** Cell padding on both sides plus the gridline. */
const PADDING = 24;

export type TextMeasure = (text: string) => number;

export function autosizeWidth(header: string, samples: readonly string[], measure: TextMeasure): number {
  let widest = measure(header);
  for (const text of samples) widest = Math.max(widest, measure(text));
  return Math.min(MAX_AUTOSIZE_WIDTH, Math.max(MIN_COLUMN_WIDTH, Math.ceil(widest + PADDING)));
}

/** Measures text in `font` with a canvas; without one (tests, very old engines) assumes 7 px a character. */
export function canvasMeasure(font: string): TextMeasure {
  const context =
    typeof document !== 'undefined' ? document.createElement('canvas').getContext?.('2d') : null;
  if (!context) return (text) => text.length * 7;
  context.font = font;
  return (text) => context.measureText(text).width;
}
