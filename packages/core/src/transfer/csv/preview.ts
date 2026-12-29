import type { CsvImportOptions, CsvPreview, EngineId } from '@suite/contracts';

import { isInvalidEncoding } from '../decode';
import { detectHeader } from './detect';
import { inferColumnType } from './infer';
import { readCsv, readSample, resolveFormat, type CsvFormat, type CsvRecord } from './parse';

// transfer.csvPreview (WP 2.5 item 3): the detected format, the first 100 rows, inferred types for the target engine
// and a row estimate from the file size.

/** Rows shown in the preview. */
export const PREVIEW_ROWS = 100;
/** Rows read to infer types and estimate the row count. */
export const INFER_ROWS = 1000;

export const DEFAULT_CSV_OPTIONS: CsvImportOptions = {
  encoding: 'auto',
  delimiter: 'auto',
  quote: '"',
  header: 'auto',
  nullText: '',
  emptyAsNull: false,
  trim: false,
  useTransaction: true,
  onError: 'abort',
  batchRows: 500,
};

export interface CsvLayout {
  format: CsvFormat;
  header: boolean;
  /** Column names: the header's, or column1…columnN. */
  columns: string[];
  /** Records read for the layout, header first when there is one. */
  head: CsvRecord[];
  /** Whether `head` holds the whole file. */
  complete: boolean;
  /** The file size in bytes. */
  size: number;
}

/** Up to `maxRecords` records from the start of the file, and whether that is all of them. */
async function readHead(
  filePath: string,
  format: CsvFormat,
  options: Partial<CsvImportOptions>,
  maxRecords: number,
): Promise<{ head: CsvRecord[]; complete: boolean }> {
  const reader = readCsv(filePath, format, {
    nullText: options.nullText ?? DEFAULT_CSV_OPTIONS.nullText,
    emptyAsNull: options.emptyAsNull ?? DEFAULT_CSV_OPTIONS.emptyAsNull,
    trim: options.trim ?? DEFAULT_CSV_OPTIONS.trim,
  });
  const head: CsvRecord[] = [];
  try {
    for await (const record of reader.records) {
      if (head.length === maxRecords) return { head, complete: false };
      head.push(record);
    }
  } finally {
    reader.close();
  }
  return { head, complete: true };
}

/**
 * Reads the start of the file: format, header and column names. A file detected as UTF-8 from its sample, without a
 * byte-order mark, whose records read here aren't all UTF-8 after all is read as Latin-1 (hunt 8 F5).
 */
export async function readLayout(
  filePath: string,
  options: Partial<CsvImportOptions>,
  maxRecords = INFER_ROWS + 1,
): Promise<CsvLayout> {
  const { sample, size } = await readSample(filePath);
  let format = resolveFormat(sample, size, options);
  let read: { head: CsvRecord[]; complete: boolean };
  try {
    read = await readHead(filePath, format, options, maxRecords);
  } catch (error) {
    const detected = !options.encoding || options.encoding === 'auto';
    if (!(detected && format.encoding === 'utf8' && format.bom === 0 && isInvalidEncoding(error)))
      throw error;
    format = resolveFormat(sample, size, { ...options, encoding: 'latin1' });
    read = await readHead(filePath, format, options, maxRecords);
  }
  const { head, complete } = read;
  const header =
    options.header === undefined || options.header === 'auto'
      ? detectHeader(head.slice(0, 20).map((r) => r.raw))
      : options.header;
  const width = Math.max(0, ...head.map((r) => r.raw.length));
  const names = header ? (head[0]?.raw ?? []) : [];
  const columns = Array.from({ length: Math.max(width, names.length) }, (_, i) => {
    const name = names[i]?.trim();
    return name ? name : `column${i + 1}`;
  });
  return { format, header, columns, head, complete, size };
}

export async function csvPreview(
  filePath: string,
  options: Partial<CsvImportOptions>,
  targetEngine: EngineId,
): Promise<CsvPreview> {
  const layout = await readLayout(filePath, options);
  const rows = layout.header ? layout.head.slice(1) : layout.head;
  const inferred = layout.columns.map((name, i) => ({
    name,
    dataType: inferColumnType(
      rows.map((r) => r.values[i] ?? null),
      targetEngine,
    ),
  }));
  let rowEstimate: number | null = rows.length;
  if (!layout.complete) {
    // Bytes per row from the first rows, scaled to the file size.
    const sampleBytes = Buffer.byteLength(rows.map((r) => r.raw.join(',')).join('\n'), 'utf8') + rows.length;
    rowEstimate = sampleBytes > 0 ? Math.round((layout.size / sampleBytes) * rows.length) : null;
  }
  return {
    encoding: layout.format.encoding,
    delimiter: layout.format.delimiter,
    header: layout.header,
    columns: layout.columns,
    sample: rows.slice(0, 100).map((r) => layout.columns.map((_, i) => r.raw[i] ?? '')),
    inferred,
    rowEstimate,
  };
}
