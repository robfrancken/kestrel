import path from 'node:path';

import type { CellValue, ExportFormat, ExportOptions, ExportSource } from '@suite/contracts';
import type { Dialect } from '@suite/driver-api';

import type { CoreServices, JobHandle, OriginPort } from '#core/services';
import { ensureOpen, plural, portableDialect, throwIfCancelled } from '../common';
import { requireFolder } from '../io';
import { mysqlScriptFrame } from './mysql';
import { resolveSource, type ExportUnit, type RowSink } from './sources';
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
 * name, then a counter, so no file replaces another.
 */
export function exportFileNames(
  refs: { schema: string | null; name: string }[],
  extension: string,
): string[] {
  const counts = new Map<string, number>();
  for (const ref of refs) counts.set(ref.name, (counts.get(ref.name) ?? 0) + 1);
  const used = new Set<string>();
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

/** `sink` without the `omitted` columns: they leave the names and every row. */
function withoutColumns(sink: RowSink, omitted: ReadonlySet<string>): RowSink {
  let kept: number[] = [];
  return {
    columns: (names) => {
      kept = names.flatMap((name, i) => (omitted.has(name) ? [] : [i]));
      return sink.columns(kept.map((i) => names[i] ?? ''));
    },
    rows: (rows) => sink.rows(rows.map((row) => kept.map((i): CellValue => row[i] ?? null))),
  };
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
  const writer = await createTempFileWriter(filePath);
  let rows = 0;
  try {
    let formatter: ReturnType<typeof createExportFormatter> | null = null;
    // The BOM starts the file, before a SQL file's set-up and DDL.
    await writer.write((params.options.bom ? '\uFEFF' : '') + frame.header);
    const sink: RowSink = {
      columns: async (names) => {
        formatter = createExportFormatter(params.format, params.options, {
          columns: names,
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
        await writer.write(formatter.rows(batch));
        rows += batch.length;
        job.progress({ processed: progress.done + rows, total: progress.total, unit: 'rows' });
      },
    };
    // A generated column takes no value: an INSERT that gives one fails (ROB-112).
    const generated = params.format === 'sql' ? await unit.generatedColumns() : [];
    await unit.feed(job, generated.length > 0 ? withoutColumns(sink, new Set(generated)) : sink);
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
  const units = await resolveSource(services, source, origin);
  // SQL is written for the engine its rows came from: one that isn't known is refused now (ROB-107).
  const dialects = units.map((unit) =>
    params.format === 'sql' ? portableDialect(services, unit.engine) : undefined,
  );
  const targets =
    source.kind === 'tables'
      ? exportFileNames(source.refs, EXTENSIONS[params.format]).map((name) => path.join(filePath, name))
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
