import { setImmediate as yieldToLoop } from 'node:timers/promises';

import {
  suiteError,
  type CellValue,
  type EditableInfo,
  type SuiteError,
  type SuiteErrorException,
  type ResultInfo,
  type SortSpec,
} from '@suite/contracts';

import type { CorePaths, Logger, OriginPort, ResultSource, ResultStore, ResultWriter } from '#core/services';
import { newResultId } from './ids';
import { MemoryTier } from './memory-tier';
import { removeStaleSpillDirs, SpillDb } from './spill-db';
import { SpillTier } from './spill-tier';
import { LARGE_BYTES } from './values';
import { buildView } from './view';

// The result store (spec 01 §4.3, 02 §6.3). Every result starts in the memory tier and moves to the spill tier (a
// table in a per-process SQLite file) when it passes the per-result limits, or when the store passes its budget and
// it is the largest memory result. Writes to the spill database run in transactions sized to stay well under the
// 50 ms event-loop budget, yielding between them, and `append` resolves only once its rows are stored.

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
  /** Most bytes the spill file may take; Infinity leaves it to the disk. */
  spillBytes: number;
  /** Target duration of one spill transaction, in ms. */
  sliceMs: number;
}

export const DEFAULT_LIMITS: ResultLimits = {
  memoryRows: 50_000,
  memoryBytes: 64 * 1024 * 1024,
  storeBytes: 256 * 1024 * 1024,
  windowRows: 5000,
  windowBytes: 8 * 1024 * 1024,
  largeBytes: LARGE_BYTES,
  spillBytes: Infinity,
  sliceMs: 10,
};

export interface ResultStoreDeps {
  paths: CorePaths;
  logger: Logger;
  limits?: Partial<ResultLimits>;
}

/** The store plus what its owner and tests need beyond the frozen interface. */
export interface ResultStoreHandle extends ResultStore {
  /** Approximate heap bytes held by memory-tier results. */
  memoryBytes(): number;
  /** Where a result's rows live. */
  tierOf(resultId: string): 'memory' | 'spill';
  /** The tables in the spill database. */
  spillTables(): string[];
  /** Closes every result and removes the store's files. */
  dispose(): void;
}

type ResultMeta = Parameters<ResultStore['create']>[0];

export interface Entry {
  info: ResultInfo;
  origin: OriginPort;
  source: ResultSource | null;
  memory: MemoryTier | null;
  spill: SpillTier | null;
  /** Set while the result moves to the spill tier. */
  migrating: Promise<void> | null;
  /** Moving to disk failed once; don't try again. */
  spillFailed: boolean;
  /** Serializes appends. */
  queue: Promise<void>;
  closed: boolean;
}

const notFound = (resultId: string) =>
  suiteError('NOT_FOUND', `Result ${resultId} not found`, { hint: 'It may have been closed.' });

function ioError(error: unknown): SuiteErrorException {
  const code = (error as { code?: unknown } | null)?.code;
  const full = code === 'SQLITE_FULL';
  return suiteError(
    'IO_ERROR',
    full
      ? 'There is not enough disk space to keep the whole result'
      : 'The result could not be written to disk',
    {
      ...(full ? {} : { detail: error instanceof Error ? error.message : String(error) }),
      hint: 'The rows fetched so far are still available.',
    },
  );
}

function checkWindow(offset: number, limit: number): void {
  if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 0)
    throw suiteError('INVALID_INPUT', 'offset and limit must be non-negative integers');
}

export function createResultStore(deps: ResultStoreDeps): ResultStoreHandle {
  const limits: ResultLimits = { ...DEFAULT_LIMITS, ...deps.limits };
  const entries = new Map<string, Entry>();
  removeStaleSpillDirs(deps.paths.tempDir, deps.logger);
  const spillDb = new SpillDb(deps.paths.tempDir, deps.logger, limits.spillBytes);
  /** Rows per spill transaction, adapted to `limits.sliceMs`. */
  let sliceRows = 500;
  /** When ingestion last let the event loop run. Memory-tier appends settle as microtasks only. */
  let lastYield = performance.now();

  const pause = async (): Promise<void> => {
    await yieldToLoop();
    lastYield = performance.now();
  };

  /** Lets the event loop run when ingestion has held it for a slice. */
  const breathe = (): Promise<void> | undefined =>
    performance.now() - lastYield >= limits.sliceMs ? pause() : undefined;

  const get = (resultId: string): Entry => {
    const entry = entries.get(resultId);
    if (!entry) throw notFound(resultId);
    return entry;
  };

  const end = (entry: Entry, truncated: boolean): void => {
    entry.info.complete = true;
    entry.info.truncated ||= truncated;
  };

  /** Writes `rows` to `tier` in timed slices, yielding between them; `after` runs after each committed slice. */
  async function writeSliced(
    tier: SpillTier,
    rows: CellValue[][],
    shouldStop: () => boolean,
    after: () => void,
  ): Promise<void> {
    for (let at = 0; at < rows.length;) {
      if (shouldStop()) return;
      const slice = rows.slice(at, at + sliceRows);
      const started = performance.now();
      tier.insert(slice);
      const took = performance.now() - started;
      at += slice.length;
      after();
      // Size the next slice from this one's rate, smoothed, so a transaction stays near `sliceMs`.
      const target = (slice.length * limits.sliceMs) / Math.max(took, 0.1);
      sliceRows = Math.max(20, Math.min(20_000, Math.round((sliceRows + target) / 2)));
      await pause();
    }
  }

  /** Moves a memory result to the spill tier. Rejects with IO_ERROR when that fails; the rows stay in memory. */
  function migrate(entry: Entry): Promise<void> {
    if (entry.migrating) return entry.migrating;
    const memory = entry.memory;
    if (!memory) return Promise.resolve();
    entry.migrating = (async () => {
      let tier: SpillTier | null = null;
      try {
        tier = new SpillTier(spillDb, entry.info.columns.length, limits.largeBytes);
        await writeSliced(
          tier,
          memory.all,
          () => entry.closed,
          () => undefined,
        );
        if (entry.closed) {
          tier.drop();
          return;
        }
        entry.spill = tier;
        entry.memory = null;
        deps.logger.debug('Result moved to disk', { resultId: entry.info.resultId, rows: tier.count });
      } catch (error) {
        try {
          tier?.drop();
        } catch {
          // The tables may not exist.
        }
        entry.spillFailed = true;
        deps.logger.warn('Could not move a result to disk', {
          resultId: entry.info.resultId,
          message: error instanceof Error ? error.message : String(error),
        });
        throw ioError(error);
      } finally {
        entry.migrating = null;
      }
    })();
    return entry.migrating;
  }

  function memoryTotal(): number {
    let total = 0;
    for (const entry of entries.values()) total += entry.memory?.bytes ?? 0;
    return total;
  }

  /** Spills the largest memory results until the store is back under its budget. */
  async function enforceBudget(): Promise<void> {
    while (memoryTotal() > limits.storeBytes) {
      let victim: Entry | null = null;
      for (const entry of entries.values())
        if (entry.memory && !entry.migrating && !entry.spillFailed && entry.memory.count > 0)
          if (!victim || entry.memory.bytes > (victim.memory?.bytes ?? 0)) victim = entry;
      if (!victim) return;
      await migrate(victim).catch(() => undefined);
    }
  }

  async function store(entry: Entry, rows: CellValue[][]): Promise<void> {
    if (entry.migrating) await entry.migrating.catch(() => undefined);
    const id = entry.info.resultId;
    if (entry.closed) throw notFound(id);
    if (entry.info.complete) throw suiteError('INVALID_INPUT', `Result ${id} has already ended`);
    if (entry.spill) {
      const tier = entry.spill;
      try {
        await writeSliced(
          tier,
          rows,
          () => entry.closed,
          () => {
            entry.info.rowCount = tier.count;
          },
        );
      } catch (error) {
        end(entry, true);
        throw ioError(error);
      }
      if (entry.closed) throw notFound(id);
      return;
    }
    const memory = entry.memory;
    if (!memory) throw notFound(id);
    memory.append(rows);
    entry.info.rowCount = memory.count;
    if (!entry.spillFailed && (memory.count > limits.memoryRows || memory.bytes > limits.memoryBytes)) {
      try {
        await migrate(entry);
      } catch (error) {
        end(entry, true);
        throw error;
      }
    }
    await enforceBudget();
    await breathe();
  }

  function writer(entry: Entry): ResultWriter {
    const id = entry.info.resultId;
    return {
      id,
      append(rows: CellValue[][]): Promise<void> {
        const run = entry.queue.then(() => store(entry, rows));
        entry.queue = run.catch(() => undefined);
        return run;
      },
      complete({ truncated }) {
        if (!entry.closed) end(entry, truncated);
      },
      fail(error: SuiteError) {
        if (entry.closed) return;
        deps.logger.debug('Result failed', { resultId: id, code: error.code });
        end(entry, false);
      },
    };
  }

  const tierOf = (entry: Entry): MemoryTier | SpillTier => {
    const tier = entry.spill ?? entry.memory;
    if (!tier) throw notFound(entry.info.resultId);
    return tier;
  };

  function newEntry(meta: ResultMeta, memory: MemoryTier | null): Entry {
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
      source: meta.source ? { ...meta.source } : null,
      memory,
      spill: null,
      migrating: null,
      spillFailed: false,
      queue: Promise.resolve(),
      closed: false,
    };
    entries.set(entry.info.resultId, entry);
    return entry;
  }

  function closeEntry(entry: Entry): void {
    entry.closed = true;
    entries.delete(entry.info.resultId);
    entry.memory = null;
    try {
      entry.spill?.drop();
    } catch (error) {
      deps.logger.warn('Could not drop a result’s spill tables', {
        message: error instanceof Error ? error.message : String(error),
      });
    }
    entry.spill = null;
  }

  return {
    create(meta) {
      return writer(newEntry(meta, new MemoryTier(limits.largeBytes)));
    },

    info: (resultId) => structuredClone(get(resultId).info),

    sourceOf: (resultId) => {
      const { source } = get(resultId);
      return source ? { ...source } : null;
    },

    rows(resultId, offset, limit) {
      const entry = get(resultId);
      checkWindow(offset, limit);
      const end = Math.min(entry.info.rowCount, offset + Math.min(limit, limits.windowRows));
      if (end <= offset) return [];
      return tierOf(entry).window(offset, end, limits.windowBytes);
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
        throw suiteError('INVALID_INPUT', `No cell at row ${row}, column ${column}`);
      return tierOf(entry).cell(row, column);
    },

    async view(resultId, sort: SortSpec[], filterText: string | null): Promise<ResultInfo> {
      const source = get(resultId);
      if (!source.info.complete)
        throw suiteError('INVALID_INPUT', 'The result is still loading', {
          hint: 'Sort or filter it once every row has arrived.',
        });
      const names = source.info.columns.map((c) => c.name);
      const spec = sort.map((s) => ({ column: names.indexOf(s.column), desc: s.direction === 'desc' }));
      const unknown = sort.find((_, i) => (spec[i]?.column ?? -1) < 0);
      if (unknown) throw suiteError('INVALID_INPUT', `Unknown sort column ${unknown.column}`);
      if (!source.spill) await migrate(source);
      if (source.closed || !source.spill) throw notFound(resultId);
      const n = spillDb.newTable();
      const tables = { rows: `r${n}`, side: `b${n}` };
      const columnCount = source.info.columns.length;
      let count: number;
      try {
        count = buildView(spillDb.db, source.spill.tables, tables, columnCount, { sort: spec, filterText });
      } catch (error) {
        try {
          spillDb.db.exec(`DROP TABLE IF EXISTS ${tables.rows}; DROP TABLE IF EXISTS ${tables.side};`);
        } catch {
          // Nothing to drop.
        }
        throw ioError(error);
      }
      const entry = newEntry(
        {
          columns: source.info.columns,
          runId: source.info.runId,
          statementIndex: source.info.statementIndex,
          origin: source.origin,
          ...(source.source ? { source: source.source } : {}),
        },
        null,
      );
      entry.spill = new SpillTier(spillDb, columnCount, limits.largeBytes, { tables, count });
      entry.info.rowCount = count;
      entry.info.complete = true;
      entry.info.truncated = source.info.truncated;
      // A sorted or filtered view edits the same rows (WP 3.1).
      entry.info.editable = structuredClone(source.info.editable);
      entry.info.notEditableReason = source.info.notEditableReason;
      return structuredClone(entry.info);
    },

    iterate(resultId, batchSize): AsyncIterable<CellValue[][]> {
      const entry = get(resultId);
      if (!Number.isInteger(batchSize) || batchSize <= 0)
        throw suiteError('INVALID_INPUT', 'batchSize must be a positive integer');
      return {
        async *[Symbol.asyncIterator]() {
          for (let offset = 0; ; offset += batchSize) {
            if (entry.closed) throw notFound(resultId);
            const end = Math.min(entry.info.rowCount, offset + batchSize);
            if (end <= offset) return;
            yield tierOf(entry).rows(offset, end);
            await pause();
          }
        },
      };
    },

    setEditable(
      resultId,
      editable: EditableInfo | null,
      notEditableReason: ResultInfo['notEditableReason'] = null,
    ) {
      const { info } = get(resultId);
      info.editable = editable ? structuredClone(editable) : null;
      info.notEditableReason = editable ? null : notEditableReason;
    },

    close(resultIds) {
      for (const id of resultIds) {
        const entry = entries.get(id);
        if (entry) closeEntry(entry);
      }
    },

    memoryBytes: memoryTotal,

    tierOf: (resultId) => (get(resultId).spill ? 'spill' : 'memory'),

    spillTables: () => spillDb.tables(),

    dispose() {
      for (const entry of [...entries.values()]) closeEntry(entry);
      spillDb.close();
    },
  };
}
