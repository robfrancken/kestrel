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
// secret (`password`, `api_token`, and a password's digest or hash) is [redacted], always. It is a seatbelt, not a
// guard: `SELECT password AS p` defeats it, and the docs say so.

/** Column names isSecretKeyName misses, normalised as it does (security review of #433). */
const SECRET_COLUMNS: ReadonlySet<string> = new Set(['passworddigest', 'passwordhash']);

const isSecretColumn = (name: string): boolean =>
  isSecretKeyName(name) || SECRET_COLUMNS.has(name.toLowerCase().replace(/[\s_.-]/g, ''));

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
 * the first that doesn't, and the columns can take the last rows' room, so `cuts(kept)` counts the first `kept` rows'.
 */
export function resultCells(): {
  cell: (value: CellValue, column: number, columns: readonly ColumnMeta[]) => McpCell;
  cuts: (kept: number) => number;
} {
  const cuts = { count: 0 };
  /** The cuts before each row mapped. */
  const before: number[] = [];
  const secret = new Map<number, boolean>();
  return {
    cell(value, column, columns) {
      if (column === 0) before.push(cuts.count);
      let masked = secret.get(column);
      if (masked === undefined) {
        masked = isSecretColumn(columns[column]?.name ?? '');
        secret.set(column, masked);
      }
      return masked && value !== null ? REDACTED : toCell(value, cuts);
    },
    cuts: (kept) => before[kept] ?? cuts.count,
  };
}
