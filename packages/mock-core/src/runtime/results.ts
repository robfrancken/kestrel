import {
  suiteError,
  type CellValue,
  type ColumnMeta,
  type EditableInfo,
  type ResultInfo,
  type RowRange,
  type SortSpec,
} from '@suite/contracts';

import { literal, quoteIdentifier, textOf, type MockEngine } from '../fixtures/engines';
import type { MockRows } from '../fixtures/servers';
import { compareCells } from './filters';
import type { MockState } from './state';

// The result store (spec 01 §4.3): rows stay where they are (fixture arrays or generated rows), windows replace
// values over 256 KB with `large` markers, and results.cell returns the full value.

const LARGE_BYTES = 256 * 1024;
const WINDOW_BYTES = 8 * 1024 * 1024;
const COPY_BYTES = 50 * 1024 * 1024;
const VIEW_ROWS = 200_000;

interface Stored {
  info: ResultInfo;
  rows: MockRows;
  connectionId: string;
  engine: MockEngine;
  /** How many rows are visible; grows while a run streams. */
  visible: number;
}

export function arrayRows(rows: CellValue[][]): MockRows {
  return { count: () => rows.length, at: (i) => rows[i], stored: () => rows };
}

/** The hex of the first 64 bytes of `base64`, which is all a binary preview shows. */
function binaryPreview(base64: string): string {
  return [...atob(base64.slice(0, 88))]
    .slice(0, 64)
    .map((c) => c.charCodeAt(0).toString(16).padStart(2, '0'))
    .join('');
}

/** What a window shows for `value`, as the core's windows do: text and JSON over 256 KB become `large` previews, and
 *  full bytes a `binary` preview of the first 64 (a `large` one over 256 KB). */
export function windowValue(value: CellValue): CellValue {
  if (typeof value === 'string' && value.length > LARGE_BYTES)
    return { $t: 'large', kind: 'text', size: value.length, preview: value.slice(0, 1000) };
  if (value !== null && typeof value === 'object' && value.$t === 'json' && value.v.length > LARGE_BYTES)
    return { $t: 'large', kind: 'json', size: value.v.length, preview: value.v.slice(0, 1000) };
  if (value !== null && typeof value === 'object' && value.$t === 'bytes') {
    const padding = value.base64.endsWith('==') ? 2 : value.base64.endsWith('=') ? 1 : 0;
    const size = (value.base64.length / 4) * 3 - padding;
    const hex = binaryPreview(value.base64);
    return size > LARGE_BYTES
      ? { $t: 'large', kind: 'binary', size, preview: hex }
      : { $t: 'binary', size, hex };
  }
  return value;
}

function fullValue(value: CellValue): CellValue {
  if (value === null || typeof value !== 'object' || value.$t !== 'binary') return value;
  // Generated binaries repeat their first ≤ 64 bytes up to their size.
  let bytes = '';
  const pattern = value.hex.match(/../g) ?? ['00'];
  for (let i = 0; i < value.size; i++)
    bytes += String.fromCharCode(parseInt(pattern[i % pattern.length] ?? '00', 16));
  return { $t: 'bytes', base64: btoa(bytes) };
}

const csvField = (text: string): string => (/[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text);

function jsonValue(value: CellValue): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (value.$t === 'json') {
    try {
      return JSON.parse(value.v) as unknown;
    } catch {
      return value.v;
    }
  }
  if (value.$t === 'array') return value.v.map(jsonValue);
  return textOf(value);
}

export class ResultStore {
  private readonly results = new Map<string, Stored>();

  constructor(private readonly mock: MockState) {}

  create(meta: {
    connectionId: string;
    engine: MockEngine;
    runId: string | null;
    statementIndex: number | null;
    columns: ColumnMeta[];
    rows: MockRows;
    visible: number;
    complete: boolean;
    truncated?: boolean;
    editable?: EditableInfo | null;
    notEditableReason?: ResultInfo['notEditableReason'];
  }): ResultInfo {
    const resultId = this.mock.runtimeId('result');
    const info: ResultInfo = {
      resultId,
      runId: meta.runId,
      statementIndex: meta.statementIndex,
      columns: meta.columns,
      rowCount: meta.visible,
      complete: meta.complete,
      truncated: meta.truncated ?? false,
      editable: meta.editable ?? null,
      notEditableReason: meta.notEditableReason ?? null,
    };
    this.results.set(resultId, {
      info,
      rows: meta.rows,
      connectionId: meta.connectionId,
      engine: meta.engine,
      visible: meta.visible,
    });
    return structuredClone(info);
  }

  private get(resultId: string): Stored {
    const stored = this.results.get(resultId);
    if (!stored)
      throw suiteError('NOT_FOUND', `Result ${resultId} not found`, { hint: 'It may have been closed.' });
    return stored;
  }

  /** Shows more rows of a streaming result. */
  grow(resultId: string, visible: number, complete: boolean): void {
    const stored = this.get(resultId);
    stored.visible = visible;
    stored.info.rowCount = visible;
    stored.info.complete = complete;
  }

  connectionOf(resultId: string): string {
    return this.get(resultId).connectionId;
  }

  info(resultId: string): ResultInfo {
    return structuredClone(this.get(resultId).info);
  }

  /** A window of at most `limit` rows and about 8 MB. */
  rows(resultId: string, offset: number, limit: number): CellValue[][] {
    const stored = this.get(resultId);
    const out: CellValue[][] = [];
    let bytes = 0;
    for (let i = offset; i < Math.min(offset + limit, stored.visible); i++) {
      const row = (stored.rows.at(i) ?? []).map(windowValue);
      bytes += JSON.stringify(row).length;
      if (out.length > 0 && bytes > WINDOW_BYTES) break;
      out.push(row);
    }
    return out;
  }

  cell(resultId: string, row: number, column: number): CellValue {
    const stored = this.get(resultId);
    if (row >= stored.visible || column >= stored.info.columns.length)
      throw suiteError('INVALID_INPUT', `No cell at row ${row}, column ${column}`);
    return fullValue(stored.rows.at(row)?.[column] ?? null);
  }

  /** A sorted and/or filtered copy (spec 02 §5.11, results.view). */
  view(resultId: string, sort: SortSpec[], filterText: string | null): ResultInfo {
    const stored = this.get(resultId);
    if (!stored.info.complete) throw suiteError('INVALID_INPUT', 'The result is still loading');
    if (stored.visible > VIEW_ROWS)
      throw suiteError(
        'UNSUPPORTED',
        `The mock core sorts and filters at most ${VIEW_ROWS.toLocaleString('en')} rows`,
      );
    const columns = stored.info.columns;
    const at = sort.map((s) => ({
      i: columns.findIndex((c) => c.name === s.column),
      desc: s.direction === 'desc',
    }));
    if (at.some((s) => s.i < 0)) throw suiteError('INVALID_INPUT', 'Unknown sort column');
    const needle = filterText?.toLowerCase() ?? null;
    const rows: CellValue[][] = [];
    for (let i = 0; i < stored.visible; i++) {
      const row = stored.rows.at(i) ?? [];
      if (needle === null || row.some((v) => textOf(v).toLowerCase().includes(needle))) rows.push(row);
    }
    rows.sort((a, b) => {
      for (const { i, desc } of at) {
        const c = compareCells(a[i] ?? null, b[i] ?? null);
        if (c !== 0) return desc ? -c : c;
      }
      return 0;
    });
    return this.create({
      connectionId: stored.connectionId,
      engine: stored.engine,
      runId: stored.info.runId,
      statementIndex: stored.info.statementIndex,
      columns,
      rows: arrayRows(rows),
      visible: rows.length,
      complete: true,
      // A sorted or filtered view edits the same rows (WP 3.1).
      editable: stored.info.editable,
      notEditableReason: stored.info.notEditableReason,
    });
  }

  /** Formats ranges as text (spec 02 §5.11, results.copy). */
  copy(
    resultId: string,
    ranges: RowRange[],
    format: 'tsv' | 'csv' | 'json' | 'markdown' | 'sqlInsert',
    includeHeaders: boolean,
    tableName?: string,
  ): string {
    const stored = this.get(resultId);
    const parts: string[] = [];
    let size = 0;
    for (const range of ranges) {
      const columns = stored.info.columns.slice(range.colStart, range.colEnd).map((c) => c.name);
      const rows: CellValue[][] = [];
      for (let r = range.rowStart; r < Math.min(range.rowEnd, stored.visible); r++) {
        const row = (stored.rows.at(r) ?? []).slice(range.colStart, range.colEnd);
        size += JSON.stringify(row).length;
        if (size > COPY_BYTES)
          throw suiteError('INVALID_INPUT', 'That is too much to copy', {
            hint: 'Export the result to a file instead.',
          });
        rows.push(row);
      }
      parts.push(this.format(stored.engine, columns, rows, format, includeHeaders, tableName ?? 'result'));
    }
    return parts.join('\n');
  }

  private format(
    engine: MockEngine,
    columns: string[],
    rows: CellValue[][],
    format: 'tsv' | 'csv' | 'json' | 'markdown' | 'sqlInsert',
    includeHeaders: boolean,
    tableName: string,
  ): string {
    switch (format) {
      case 'tsv':
        return [...(includeHeaders ? [columns] : []), ...rows.map((r) => r.map(textOf))]
          .map((r) => r.join('\t'))
          .join('\n');
      case 'csv':
        return [...(includeHeaders ? [columns] : []), ...rows.map((r) => r.map(textOf))]
          .map((r) => r.map(csvField).join(','))
          .join('\n');
      case 'json':
        return JSON.stringify(
          rows.map((r) => Object.fromEntries(columns.map((c, i) => [c, jsonValue(r[i] ?? null)]))),
          null,
          2,
        );
      case 'markdown': {
        const cell = (text: string): string => text.replaceAll('|', '\\|').replaceAll('\n', ' ');
        const lines = rows.map((r) => `| ${r.map((v) => cell(textOf(v))).join(' | ')} |`);
        return [
          `| ${columns.map(cell).join(' | ')} |`,
          `| ${columns.map(() => '---').join(' | ')} |`,
          ...lines,
        ].join('\n');
      }
      case 'sqlInsert': {
        const target = quoteIdentifier(engine, tableName);
        const names = columns.map((c) => quoteIdentifier(engine, c)).join(', ');
        return rows
          .map(
            (r) =>
              `INSERT INTO ${target} (${names}) VALUES (${r.map((v) => literal(engine, v)).join(', ')});`,
          )
          .join('\n');
      }
    }
  }

  close(resultIds: string[]): void {
    for (const id of resultIds) this.results.delete(id);
  }

  closeForConnection(connectionId: string): void {
    for (const [id, stored] of this.results)
      if (stored.connectionId === connectionId) this.results.delete(id);
  }
}
