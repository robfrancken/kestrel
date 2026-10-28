import {
  isSecretKeyName,
  MCP_CELL_MAX,
  type CellValue,
  type ColumnMeta,
  type McpCell,
} from '@suite/contracts';

import { REDACTED } from '#core/util/redact';

// WP 5.18 plan §3.2.1 items 7 and 8: a result cell as JSON for an agent. Text is cut at MCP_CELL_MAX characters, and
// each cut is counted; numbers JSON can't hold exactly come as text; binary comes as its size only; dates and the
// other tagged values as the text the session returned. Every value in a column whose name looks like it holds a
// secret (`password`, `api_token`) is [redacted], always. It is a seatbelt, not a guard: `SELECT password AS p`
// defeats it, and the docs say so.

/** `text` cut to `max` characters, never inside a surrogate pair. */
export function cutText(text: string, max: number): string {
  if (text.length <= max) return text;
  return text.slice(0, /[\uD800-\uDBFF]/.test(text.charAt(max - 1)) ? max - 1 : max);
}

function cut(text: string, cuts: { count: number }): string {
  if (text.length > MCP_CELL_MAX) cuts.count++;
  return cutText(text, MCP_CELL_MAX);
}

function toCell(value: CellValue, cuts: { count: number }): McpCell {
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : String(value);
  if (typeof value === 'string') return cut(value, cuts);
  switch (value.$t) {
    case 'binary':
      return { binary: value.size };
    case 'bytes':
      return { binary: Buffer.byteLength(value.base64, 'base64') };
    case 'large':
      if (value.kind === 'binary') return { binary: value.size };
      cuts.count++;
      return cut(value.preview, { count: 0 });
    case 'array':
      return cut(JSON.stringify(value.v), cuts);
    default:
      return cut(value.v, cuts);
  }
}

/**
 * The cells of one result, with the cuts counted. boundedRead maps a row before it knows the row fits, and stops at
 * the first that doesn't, so `cuts(true)` leaves out that last row's.
 */
export function resultCells(): {
  cell: (value: CellValue, column: number, columns: readonly ColumnMeta[]) => McpCell;
  cuts: (lastRowDropped: boolean) => number;
} {
  const cuts = { count: 0 };
  let rowStart = 0;
  const secret = new Map<number, boolean>();
  return {
    cell(value, column, columns) {
      if (column === 0) rowStart = cuts.count;
      let masked = secret.get(column);
      if (masked === undefined) {
        masked = isSecretKeyName(columns[column]?.name ?? '');
        secret.set(column, masked);
      }
      return masked && value !== null ? REDACTED : toCell(value, cuts);
    },
    cuts: (lastRowDropped) => (lastRowDropped ? rowStart : cuts.count),
  };
}
