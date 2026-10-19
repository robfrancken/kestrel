import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setImmediate as yieldToLoop } from 'node:timers/promises';

import {
  suiteError,
  type CellValue,
  type ColumnMeta,
  type ResultInfo,
  type RowRange,
} from '@suite/contracts';

import { pathGrantsOf } from '../files';
import { createFormatter, textOf, type RowFormat } from '../formats';
import { resultSource } from '../runtime/editability';
import { defineHandlers } from '../server/handlers';
import type { CoreServices } from '../services';
import { portableDialect } from '../transfer/common';
import { resultInsertColumns } from '../transfer/insert-columns';

// results.* (spec 02 §5.11, 01 §4.3). WP 1.6 owns this file.

/** results.copy refuses text longer than this (spec 01 §4.3); exports have no such limit. */
const COPY_LIMIT = 50 * 1024 * 1024;
const WINDOW_ROWS = 5000;

/** True when a window shows a preview instead of the value. */
const preview = (value: CellValue): boolean =>
  value !== null && typeof value === 'object' && (value.$t === 'large' || value.$t === 'binary');

function checkRange(range: RowRange, info: ResultInfo): RowRange {
  const { rowStart, rowEnd, colStart, colEnd } = range;
  if (
    ![rowStart, rowEnd, colStart, colEnd].every((n) => Number.isInteger(n) && n >= 0) ||
    rowEnd < rowStart ||
    colEnd < colStart ||
    colEnd > info.columns.length
  )
    throw suiteError('INVALID_INPUT', `The range ${JSON.stringify(range)} is not inside the result`);
  return { rowStart, rowEnd: Math.min(rowEnd, info.rowCount), colStart, colEnd };
}

const tooLarge = () =>
  suiteError('INVALID_INPUT', 'That is too much to copy to the clipboard (more than 50 MB)', {
    hint: 'Export the result to a file instead.',
  });

/**
 * Where Copy as SQL INSERT writes the `copied` columns (ROB-112). An editable result goes into its table, as the
 * renderer names it. Columns all read from one table go into that table, under its column names, unless the caller
 * names another object: a table page of a view reports the view's base table, but its names are the view's own.
 * Anything else goes into the table the caller names, or the generic `result`, under the result's own names.
 */
function copyTarget(
  info: ResultInfo,
  copied: ColumnMeta[],
  tableName: string | undefined,
): { intoTable: boolean; tableName: string | undefined } {
  if (info.editable) return { intoTable: true, tableName };
  const read = resultSource(copied);
  if ('table' in read && (tableName === undefined || tableName === read.table.table))
    return { intoTable: true, tableName: read.table.table };
  return { intoTable: false, tableName };
}

async function copy(
  services: CoreServices,
  signal: AbortSignal,
  params: {
    resultId: string;
    ranges: RowRange[];
    format: RowFormat;
    includeHeaders: boolean;
    tableName?: string;
  },
): Promise<string> {
  const { results } = services;
  const { resultId } = params;
  const info = results.info(resultId);
  const ranges = params.ranges.map((r) => checkRange(r, info));
  // INSERTs are written for the engine the rows came from, editable or not (ROB-107), as recorded (ROB-112).
  const dialect =
    params.format === 'sqlInsert'
      ? portableDialect(services, results.sourceOf(resultId)?.engine ?? null)
      : undefined;
  const parts: string[] = [];
  let size = 0;
  for (const range of ranges) {
    const copied = info.columns.slice(range.colStart, range.colEnd);
    const indices = copied.map((_, i) => range.colStart + i);
    const { intoTable, tableName } = copyTarget(info, copied, params.tableName);
    // The range comes first: an INSERT leaves out generated columns and repeats among the copied columns only, so no
    // column is lost to one outside the range (ROB-112). Other formats write every column under its own name.
    const columns = dialect
      ? await resultInsertColumns(services, resultId, { indices, intoTable })
      : copied.map((column, i) => ({ index: range.colStart + i, name: column.name }));
    const formatter = createFormatter(params.format, {
      columns: columns.map((c) => c.name),
      includeHeaders: params.includeHeaders,
      ...(tableName !== undefined ? { tableName } : {}),
      ...(dialect ? { dialect } : {}),
    });
    let text = formatter.begin();
    for (let offset = range.rowStart; offset < range.rowEnd;) {
      if (signal.aborted) throw suiteError('CANCELLED', 'Copy cancelled');
      const window = results.rows(resultId, offset, Math.min(WINDOW_ROWS, range.rowEnd - offset));
      if (window.length === 0) break;
      const batch = window.map((row, k) =>
        columns.map(({ index }) => {
          const value = row[index] ?? null;
          return preview(value) ? results.cell(resultId, offset + k, index) : value;
        }),
      );
      text += formatter.rows(batch);
      if (size + text.length > COPY_LIMIT) throw tooLarge();
      offset += window.length;
      await yieldToLoop();
    }
    text += formatter.end();
    size += text.length + 1;
    if (size > COPY_LIMIT) throw tooLarge();
    parts.push(text);
  }
  return parts.join('\n');
}

/** The bytes a cell's file holds: binary as is, everything else as UTF-8 text. */
function fileContent(value: CellValue): Buffer | string {
  if (value !== null && typeof value === 'object') {
    if (value.$t === 'bytes') return Buffer.from(value.base64, 'base64');
    // cell() returns bytes whenever the store has every byte; a bare preview would save a fragment.
    if (value.$t === 'binary')
      throw suiteError('UNSUPPORTED', 'Only a preview of this binary value is available', {
        hint: 'The driver did not hand the store the full value.',
      });
  }
  return textOf(value);
}

export default defineHandlers({
  'results.info': ({ resultId }, { services }) => services.results.info(resultId),

  'results.rows': ({ resultId, offset, limit }, { services }) => ({
    offset,
    rows: services.results.rows(resultId, offset, limit),
  }),

  'results.cell': ({ resultId, row, column }, { services }) => ({
    value: services.results.cell(resultId, row, column),
  }),

  'results.view': ({ resultId, sort, filterText }, { services }) =>
    services.results.view(resultId, sort, filterText),

  'results.copy': async (params, { services, signal }) => ({ text: await copy(services, signal, params) }),

  // The save dialog's path only (ROB-99); the value goes to its real path.
  'results.saveCell': async ({ resultId, row, column, filePath }, { services }) => {
    const target = await pathGrantsOf(services).require(filePath, 'write');
    const content = fileContent(services.results.cell(resultId, row, column));
    try {
      await writeFile(target, content);
    } catch (error) {
      throw suiteError('IO_ERROR', `Could not save the value to ${path.basename(filePath)}`, {
        detail:
          (error as NodeJS.ErrnoException).code ?? (error instanceof Error ? error.message : String(error)),
      });
    }
  },

  'results.close': ({ resultIds }, { services }) => {
    services.results.close(resultIds);
  },
});
