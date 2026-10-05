import {
  ftError,
  type CellValue,
  type ColumnMeta,
  type EditableInfo,
  type FtError,
  type ResultInfo,
} from '@suite/contracts';

import type { CorePaths, Logger, OriginPort, ResultStore, ResultWriter } from '../../services';
import { newResultId } from './ids';
import { MemoryTier } from './memory-tier';
import { rowSize } from './size';
import { fullValue, LARGE_BYTES, windowRow } from './values';

// The result store (spec 01 §4.3, 02 §6.3).

export interface ResultLimits {
  /** Rows a result keeps in memory before it spills. */
  memoryRows: number;
  /** Approximate heap bytes a result keeps in memory before it spills. */
  memoryBytes: number;
  /** Approximate heap bytes all memory-tier results may hold together. */
  storeBytes: number;
  /** Rows per window. */
  windowRows: number;
  /** Approximate serialized bytes per window. */
  windowBytes: number;
  /** Values above this many bytes become `large` previews in windows. */
  largeBytes: number;
}

export const DEFAULT_LIMITS: ResultLimits = {
  memoryRows: 50_000,
  memoryBytes: 64 * 1024 * 1024,
  storeBytes: 256 * 1024 * 1024,
  windowRows: 5000,
  windowBytes: 8 * 1024 * 1024,
  largeBytes: LARGE_BYTES,
};

export interface ResultStoreDeps {
  paths: CorePaths;
  logger: Logger;
  now?: () => number;
  limits?: Partial<ResultLimits>;
}

/** The store plus what its owner needs beyond the frozen interface. */
export interface ResultStoreHandle extends ResultStore {
  /** Approximate heap bytes held by memory-tier results. */
  memoryBytes(): number;
  /** Closes every result and removes the store's files. */
  dispose(): void;
}

interface Entry {
  info: ResultInfo;
  origin: OriginPort;
  memory: MemoryTier;
  /** Serializes appends. */
  queue: Promise<void>;
  closed: boolean;
}

const notFound = (resultId: string) =>
  ftError('NOT_FOUND', `Result ${resultId} not found`, { hint: 'It may have been closed.' });

function checkWindow(offset: number, limit: number): void {
  if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 0)
    throw ftError('INVALID_INPUT', 'offset and limit must be non-negative integers');
}

export function createResultStore(deps: ResultStoreDeps): ResultStoreHandle {
  const limits: ResultLimits = { ...DEFAULT_LIMITS, ...deps.limits };
  const entries = new Map<string, Entry>();

  const get = (resultId: string): Entry => {
    const entry = entries.get(resultId);
    if (!entry) throw notFound(resultId);
    return entry;
  };

  const end = (entry: Entry, truncated: boolean): void => {
    entry.info.complete = true;
    entry.info.truncated ||= truncated;
  };

  function writer(entry: Entry): ResultWriter {
    const id = entry.info.resultId;
    return {
      id,
      append(rows: CellValue[][]): Promise<void> {
        const run = entry.queue.then(() => {
          if (entry.closed) throw notFound(id);
          if (entry.info.complete) throw ftError('INVALID_INPUT', `Result ${id} has already ended`);
          entry.memory.append(rows);
          entry.info.rowCount = entry.memory.count;
        });
        entry.queue = run.catch(() => undefined);
        return run;
      },
      complete({ truncated }) {
        if (!entry.closed) end(entry, truncated);
      },
      fail(error: FtError) {
        if (entry.closed) return;
        deps.logger.debug('Result failed', { resultId: id, code: error.code });
        end(entry, false);
      },
    };
  }

  return {
    create(meta: {
      columns: ColumnMeta[];
      runId: string | null;
      statementIndex: number | null;
      origin: OriginPort;
    }) {
      const entry: Entry = {
        info: {
          resultId: newResultId(),
          runId: meta.runId,
          statementIndex: meta.statementIndex,
          columns: structuredClone(meta.columns),
          rowCount: 0,
          complete: false,
          truncated: false,
          editable: null,
          notEditableReason: null,
        },
        origin: meta.origin,
        memory: new MemoryTier(),
        queue: Promise.resolve(),
        closed: false,
      };
      entries.set(entry.info.resultId, entry);
      return writer(entry);
    },

    info: (resultId) => structuredClone(get(resultId).info),

    rows(resultId, offset, limit) {
      const entry = get(resultId);
      checkWindow(offset, limit);
      const end = Math.min(entry.info.rowCount, offset + Math.min(limit, limits.windowRows));
      const out: CellValue[][] = [];
      let bytes = 0;
      for (let i = offset; i < end; i++) {
        const row = windowRow(entry.memory.row(i) ?? [], limits.largeBytes);
        bytes += rowSize(row);
        if (out.length > 0 && bytes > limits.windowBytes) break;
        out.push(row);
      }
      return out;
    },

    cell(resultId, row, column) {
      const entry = get(resultId);
      if (
        !Number.isInteger(row) ||
        !Number.isInteger(column) ||
        row < 0 ||
        column < 0 ||
        row >= entry.info.rowCount ||
        column >= entry.info.columns.length
      )
        throw ftError('INVALID_INPUT', `No cell at row ${row}, column ${column}`);
      return fullValue(entry.memory.row(row)?.[column] ?? null);
    },

    view(): Promise<ResultInfo> {
      return Promise.reject(ftError('UNSUPPORTED', 'Result views are not implemented yet'));
    },

    iterate(): AsyncIterable<CellValue[][]> {
      throw ftError('UNSUPPORTED', 'Iterating results is not implemented yet');
    },

    setEditable(resultId, editable: EditableInfo | null) {
      get(resultId).info.editable = editable ? structuredClone(editable) : null;
    },

    close(resultIds) {
      for (const id of resultIds) {
        const entry = entries.get(id);
        if (!entry) continue;
        entry.closed = true;
        entries.delete(id);
      }
    },

    memoryBytes() {
      let total = 0;
      for (const entry of entries.values()) total += entry.memory.bytes;
      return total;
    },

    dispose() {
      this.close([...entries.keys()]);
    },
  };
}
