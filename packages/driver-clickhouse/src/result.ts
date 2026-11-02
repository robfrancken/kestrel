import { suiteError, type CellValue, type ColumnMeta } from '@suite/contracts';
import type { ExecuteOptions } from '@suite/driver-api';

import type { Stop } from './errors';
import { ProgressThrottle, progressOf } from './progress';
import type { ColumnSpec, LineHandlers } from './stream';
import { parseType, type ChType } from './type-name';
import { cellOf, columnMetaOf, ValueShapeError } from './values';

// Where one statement's answer goes (WP 5.5 plan §2.6, step 5): columns once, rows converted per column and handed to
// the core in `batchSize` batches, each awaited (backpressure), progress through the throttle, and totals and
// extremes as notices. A batch handed on while the statement is stopped stops waiting for it, so cancel and the
// statement timeout reject at once.

const MAX_EXTRA_TEXT = 1024;
const EXTRAS = { totals: 'Totals', min: 'Minimum', max: 'Maximum' } as const;

const unreadable = () => suiteError('QUERY_ERROR', 'The server’s answer couldn’t be read.');

export const valuesSettingsError = () =>
  suiteError(
    'QUERY_ERROR',
    'This query’s SETTINGS change how ClickHouse sends values, so they can’t be shown exactly.',
    {
      hint: 'Remove the output_format_* and date_time_output_format settings.',
    },
  );

export class ResultSink implements LineHandlers {
  columns: ColumnMeta[] | null = null;
  /** The last `progress` line as the server wrote it, for `written_rows`. */
  lastProgress: Record<string, string> | null = null;
  readonly throttle: ProgressThrottle;
  private types: ChType[] = [];
  private batch: CellValue[][] = [];

  constructor(
    private readonly opts: ExecuteOptions,
    private readonly zone: string,
    private readonly stopped: Promise<Stop>,
  ) {
    this.throttle = new ProgressThrottle(opts.onProgress?.bind(opts));
  }

  meta(columns: ColumnSpec[]): void {
    if (this.columns !== null) throw unreadable();
    this.types = columns.map((column) => parseType(column.type));
    this.columns = columns.map((column, i) => columnMetaOf(column, this.types[i]));
    this.opts.onColumns(this.columns);
  }

  row(values: unknown[]): void | Promise<void> {
    if (this.columns === null || values.length !== this.types.length) throw unreadable();
    this.batch.push(values.map((value, i) => this.cell(value, i)));
    if (this.batch.length >= this.opts.batchSize) return this.flush();
  }

  progress(line: Record<string, string>): void {
    this.lastProgress = line;
    this.throttle.push(progressOf(line));
  }

  extra(kind: 'totals' | 'min' | 'max', values: unknown[]): void {
    const text = JSON.stringify(values);
    this.opts.onNotice?.(
      `${EXTRAS[kind]}: ${text.length > MAX_EXTRA_TEXT ? `${text.slice(0, MAX_EXTRA_TEXT)}…` : text}`,
    );
  }

  /** Hands the rows read so far to the core, and waits for it, or for the statement to stop. */
  async flush(): Promise<void> {
    if (this.batch.length === 0) return;
    const rows = this.batch;
    this.batch = [];
    await Promise.race([this.opts.onRows(rows), this.stopped]);
  }

  private cell(value: unknown, index: number): CellValue {
    const type = this.types[index] ?? parseType('');
    try {
      return cellOf(value, type, this.zone);
    } catch (error) {
      if (!(error instanceof ValueShapeError)) throw error;
      if (error.settings) throw valuesSettingsError();
      const column = this.columns?.[index];
      throw suiteError(
        'QUERY_ERROR',
        `A value in column “${column?.name ?? index + 1}” (${column?.typeName ?? 'unknown type'}) came in a form this connection can’t read.`,
      );
    }
  }
}
