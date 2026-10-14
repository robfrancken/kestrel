import type { CellValue } from '@suite/contracts';

// Database values as picker text (database 1.x §3.2): plain text, never HTML, cut at 200 characters with the full
// text kept for the tooltip.

export const LABEL_LIMIT = 200;

/** Text longer than LABEL_LIMIT characters, cut with an ellipsis. */
export const cutText = (full: string): string =>
  full.length > LABEL_LIMIT ? `${full.slice(0, LABEL_LIMIT)}…` : full;

function fullText(value: CellValue): string {
  if (value === null) return 'NULL';
  if (typeof value !== 'object') return String(value);
  switch (value.$t) {
    case 'binary':
      return `0x${value.hex}`;
    case 'bytes':
      return value.base64;
    case 'large':
      return value.preview;
    case 'array':
      return JSON.stringify(value.v);
    default:
      return value.v;
  }
}

/** A cell value as label text, cut at 200 characters (`full` keeps everything for the tooltip). */
export function cellText(value: CellValue): { text: string; full: string } {
  const full = fullText(value);
  return { text: cutText(full), full };
}
