import path from 'node:path';

import type { ExportFormat, ExportOptions, ExportSource } from '@suite/contracts';

import type { CoreServices, JobHandle, OriginPort } from '../../services';
import { ensureOpen, plural, throwIfCancelled } from '../common';
import { requireFolder } from '../io';
import { dialectFor, resolveSource, type ExportUnit } from './sources';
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

/** Writes one unit to `filePath`; returns the rows written. */
async function exportUnit(
  services: CoreServices,
  unit: ExportUnit,
  params: ExportParams,
  filePath: string,
  job: JobHandle,
  progress: { done: number; total: number | null },
): Promise<number> {
  const writer = await createTempFileWriter(filePath);
  let rows = 0;
  try {
    let formatter: ReturnType<typeof createExportFormatter> | null = null;
    await unit.feed(job, {
      columns: async (names) => {
        const dialect = dialectFor(services, unit);
        formatter = createExportFormatter(params.format, params.options, {
          columns: names,
          tableName: unit.tableName,
          ...(dialect ? { dialect } : {}),
        });
        if (params.format === 'sql' && params.options.sqlIncludeCreate) {
          const ddl = (await unit.ddl())?.trim();
          if (ddl) {
            const nl = params.options.lineEnding === 'crlf' ? '\r\n' : '\n';
            await writer.write(`${ddl.endsWith(';') ? ddl : `${ddl};`}${nl}${nl}`.replace(/\r?\n/g, nl));
          }
        }
        await writer.write(formatter.begin());
      },
      rows: async (batch) => {
        if (!formatter) return;
        await writer.write(formatter.rows(batch));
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
  const targets = several
    ? units.map((u) => path.join(filePath, `${u.tableName}.${EXTENSIONS[params.format]}`))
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
      await exportUnit(services, unit, params, targets[i] ?? filePath, job, progress);
    }
    const what = plural(progress.done, 'row');
    return several
      ? { summary: `${what} exported from ${plural(units.length, 'table')}`, outputPath: filePath }
      : { summary: `${what} exported`, outputPath: filePath };
  });
  return { jobId: info.jobId };
}
