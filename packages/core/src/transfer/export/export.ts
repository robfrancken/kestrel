import { readdir } from 'node:fs/promises';
import path from 'node:path';

import type { ExportFormat, ExportOptions, ExportSource } from '@suite/contracts';
import type { Dialect } from '@suite/driver-api';

import type { CoreServices, JobHandle, OriginPort } from '#core/services';
import { ensureOpen, plural, portableDialect, throwIfCancelled } from '../common';
import { ioError, requireFolder } from '../io';
import { mysqlScriptFrame } from './mysql';
import { resolveSource, type ExportUnit } from './sources';
import { createExportFormatter, createTempFileWriter, EXTENSIONS } from './writer';

// transfer.export (spec 02 §5.19, WP 2.5 item 2): rows stream from the source through a formatter into a temporary
// file with backpressure; the file is renamed into place on success and removed on cancel or error.

export interface ExportParams {
  source: ExportSource;
  format: ExportFormat;
  options: ExportOptions;
  /** For `tables`, a folder. */
  filePath: string;
}

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i;

/** A table name as a file name: no path separators or characters Windows refuses, never `.`/`..` or a device name. */
function fileSafe(name: string): string {
  // eslint-disable-next-line no-control-regex
  const safe = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_');
  if (/^\.*$/.test(safe)) return '_';
  return WINDOWS_RESERVED.test(safe) ? `_${safe}` : safe;
}

/**
 * One file name per table for a several-table export: the table's name, the schema added when two tables share a
 * name, then a counter, so no file replaces another or one of the folder's `existing` files, in any case (review of
 * #102: the folder is one the user chose to create files in, and the renderer names the tables).
 */
export function exportFileNames(
  refs: { schema: string | null; name: string }[],
  extension: string,
  existing: Iterable<string> = [],
): string[] {
  const counts = new Map<string, number>();
  for (const ref of refs) counts.set(ref.name, (counts.get(ref.name) ?? 0) + 1);
  const used = new Set([...existing].map((name) => name.toLowerCase()));
  return refs.map((ref, i) => {
    const qualified =
      i > 0 && (counts.get(ref.name) ?? 0) > 1 && ref.schema ? `${ref.schema}.${ref.name}` : ref.name;
    const base = fileSafe(qualified);
    let name = `${base}.${extension}`;
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base}-${n}.${extension}`;
    used.add(name.toLowerCase());
    return name;
  });
}

function connectionsOf(source: ExportSource): string[] {
  switch (source.kind) {
    case 'table':
      return [source.ref.connectionId];
    case 'tables':
      return [...new Set(source.refs.map((r) => r.connectionId))];
    case 'query':
      return [source.connectionId];
    case 'result':
      return [];
  }
}

/** The session set-up a SQL file written in `dialect` starts with, and its end; none for other files. */
function scriptFrame(dialect: Dialect | undefined, nl: string): { header: string; footer: string } {
  const mysql = dialect?.sqlToolsDialect === 'mysql' || dialect?.sqlToolsDialect === 'mariadb';
  return mysql ? mysqlScriptFrame(nl) : { header: '', footer: '' };
}

/** Writes one unit to `filePath`, SQL in `dialect`; returns the rows written. */
async function exportUnit(
  unit: ExportUnit,
  dialect: Dialect | undefined,
  params: ExportParams,
  filePath: string,
  job: JobHandle,
  progress: { done: number; total: number | null },
): Promise<number> {
  const nl = params.options.lineEnding === 'crlf' ? '\r\n' : '\n';
  const frame = scriptFrame(dialect, nl);
  // A save dialog's file asked the user about replacing it; a several-table export only creates files.
  const writer = await createTempFileWriter(filePath, { replace: params.source.kind !== 'tables' });
  let rows = 0;
  try {
    let formatter: ReturnType<typeof createExportFormatter> | null = null;
    /** The cells a SQL INSERT writes, by index, when it leaves some out; null: every cell. */
    let cells: number[] | null = null;
    // The BOM starts the file, before a SQL file's set-up and DDL.
    await writer.write((params.options.bom ? '\uFEFF' : '') + frame.header);
    await unit.feed(job, {
      columns: async (names) => {
        // An INSERT writes no generated column, and an editable result's columns under its table's names (ROB-112).
        const insert = params.format === 'sql' ? await unit.insertColumns(names) : null;
        if (insert && insert.length < names.length) cells = insert.map((c) => c.index);
        formatter = createExportFormatter(params.format, params.options, {
          columns: insert ? insert.map((c) => c.name) : names,
          tableName: unit.tableName,
          ...(dialect ? { dialect } : {}),
        });
        if (params.format === 'sql' && params.options.sqlIncludeCreate) {
          const ddl = (await unit.ddl())?.trim();
          if (ddl)
            await writer.write(`${ddl.endsWith(';') ? ddl : `${ddl};`}${nl}${nl}`.replace(/\r?\n/g, nl));
        }
        await writer.write(formatter.begin());
      },
      rows: async (batch) => {
        if (!formatter) return;
        const picked = cells;
        await writer.write(
          formatter.rows(picked ? batch.map((row) => picked.map((i) => row[i] ?? null)) : batch),
        );
        rows += batch.length;
        job.progress({ processed: progress.done + rows, total: progress.total, unit: 'rows' });
      },
    });
    throwIfCancelled(job.signal);
    // A statement that returned no columns at all still leaves a valid (empty) file.
    const finalFormatter =
      formatter ??
      createExportFormatter(params.format, params.options, { columns: [], tableName: unit.tableName });
    await writer.write(formatter ? finalFormatter.end() : finalFormatter.begin() + finalFormatter.end());
    await writer.write(frame.footer);
    await writer.commit();
    progress.done += rows;
    return rows;
  } catch (error) {
    await writer.abort();
    throw error;
  }
}

/** Checks the request, then starts the export job. */
export async function startExport(
  services: CoreServices,
  params: ExportParams,
  origin: OriginPort,
): Promise<{ jobId: string }> {
  const { source, filePath } = params;
  const several = source.kind === 'tables';
  await requireFolder(several ? filePath : path.dirname(filePath));
  for (const connectionId of connectionsOf(source)) await ensureOpen(services, connectionId, origin);
  const units = await resolveSource(services, source);
  // SQL is written for the engine its rows came from: one that isn't known is refused now (ROB-107).
  const dialects = units.map((unit) =>
    params.format === 'sql' ? portableDialect(services, unit.engine) : undefined,
  );
  const targets =
    source.kind === 'tables'
      ? exportFileNames(
          source.refs,
          EXTENSIONS[params.format],
          await readdir(filePath).catch((error: unknown) => {
            throw ioError(error, `Listing the folder ${filePath}`);
          }),
        ).map((name) => path.join(filePath, name))
      : [filePath];
  const known = units.map((u) => u.total);
  const total = known.every((t) => t !== null) ? known.reduce<number>((a, b) => a + (b ?? 0), 0) : null;
  const connectionId = units[0]?.connectionId ?? '';
  const title = several
    ? `Export ${plural(units.length, 'table')} to ${filePath}`
    : `Export to ${path.basename(filePath)}`;

  const info = services.jobs.start('export', { connectionId, title, origin }, async (job) => {
    const progress = { done: 0, total };
    job.progress({ processed: 0, total, unit: 'rows' });
    for (const [i, unit] of units.entries()) {
      throwIfCancelled(job.signal);
      await exportUnit(unit, dialects[i], params, targets[i] ?? filePath, job, progress);
    }
    const what = plural(progress.done, 'row');
    return several
      ? { summary: `${what} exported from ${plural(units.length, 'table')}`, outputPath: filePath }
      : { summary: `${what} exported`, outputPath: filePath };
  });
  return { jobId: info.jobId };
}
