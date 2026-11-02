import { isSecretKeyName, type CellValue, type ColumnMeta } from '@suite/contracts';

import { REDACTED } from '#core/util/redact';
import { cutUtf8 } from '#core/util/utf8';

// The rows part of an AI context (WP 5.16 plan §3.3.2, Q8): at most 20 rows a user attached from a result, as stored.
// Every value of a column whose name looks secret is [redacted], always; binary is only its size; each cell is cut at
// 1 KiB. Arrays and other structured values go as their JSON text, cut the same way.

export const CELL_MAX_BYTES = 1024;

export type SentCell = string | number | boolean | null | { binary: number };

export interface SentRows {
  columns: string[];
  rows: SentCell[][];
}

/** A cell as plain JSON, before the cut. */
function plain(cell: CellValue): Exclude<SentCell, string> | string {
  if (cell === null || typeof cell !== 'object') return cell;
  switch (cell.$t) {
    case 'binary':
      return { binary: cell.size };
    case 'bytes':
      return { binary: Buffer.byteLength(cell.base64, 'base64') };
    case 'large':
      return cell.kind === 'binary' ? { binary: cell.size } : cell.preview;
    case 'array':
      return JSON.stringify(cell.v.map(plain));
    default:
      return cell.v;
  }
}

export function sendableRows(columns: readonly ColumnMeta[], rows: readonly CellValue[][]): SentRows {
  const secret = columns.map((column) => isSecretKeyName(column.name));
  return {
    columns: columns.map((column) => column.name),
    rows: rows.map((row) =>
      columns.map((_, at) => {
        if (secret[at]) return REDACTED;
        const cell = plain(row[at] ?? null);
        return typeof cell === 'string' ? cutUtf8(cell, CELL_MAX_BYTES) : cell;
      }),
    ),
  };
}
