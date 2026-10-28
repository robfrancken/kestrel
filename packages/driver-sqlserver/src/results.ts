import type { CellValue } from '@suite/contracts';
import type { ExecuteOptions } from '@suite/driver-api';

import type { TdsColumn, TdsHandlers, TdsPort } from './tds-port';
import { cellOf, columnMetaOf } from './values';

// What one batch reports (WP 5.3 plan §2.5): its first result set streamed to the caller in batches of `batchSize`,
// with backpressure (tedious pauses while `onRows` runs), the later result sets counted, and the DONE counts summed.

export /** What one batch reports: its first result set streamed to the caller in batches, the others counted. */
class Results {
  private columns: TdsColumn[] = [];
  private pending: CellValue[][] = [];
  /** Each `onRows` call, one after another. */
  private chain: Promise<void> = Promise.resolve();
  private active = true;
  sets = 0;
  counts: number | null = null;
  /** The caller's own error from `onColumns` or `onRows`, passed on unchanged. */
  failure: { error: unknown } | null = null;

  constructor(
    private readonly port: TdsPort,
    private readonly options: ExecuteOptions,
    /** Cancels the batch, while it still runs. */
    private readonly stop: () => void,
  ) {}

  /** Catches what a handler throws inside tedious's event: the batch stops, and the error is passed on. */
  private guard<A extends unknown[]>(handle: (...args: A) => void): (...args: A) => void {
    return (...args) => {
      if (this.failure) return;
      try {
        handle(...args);
      } catch (error) {
        this.fail(error);
      }
    };
  }

  private fail(error: unknown): void {
    this.failure ??= { error };
    this.stop();
  }

  readonly handlers: TdsHandlers = {
    columns: this.guard((columns: TdsColumn[]) => {
      if (++this.sets > 1) return;
      this.columns = columns;
      this.options.onColumns(columns.map(columnMetaOf));
    }),
    row: this.guard((values: unknown[]) => {
      if (this.sets !== 1) return;
      this.pending.push(
        values.map((value, i) => cellOf(value, this.columns[i] ?? { colName: '', type: { name: '' } })),
      );
      if (this.pending.length >= Math.max(1, this.options.batchSize)) this.flush(true);
    }),
    done: (rowCount: number | undefined) => {
      if (rowCount !== undefined) this.counts = (this.counts ?? 0) + rowCount;
    },
    info: (message: string) => this.options.onNotice?.(message),
  };

  /** Hands the rows so far to `onRows` after the ones before; `pause` holds the batch's rows meanwhile. */
  private flush(pause: boolean): void {
    const rows = this.pending;
    this.pending = [];
    if (pause) this.port.pause();
    this.chain = this.chain
      .then(() => (this.failure ? undefined : this.options.onRows(rows)))
      .then(
        () => {
          if (pause && this.active) this.port.resume();
        },
        (error: unknown) => this.fail(error),
      );
  }

  /** After the batch ended: the last rows, once every `onRows` before them has finished. */
  async finish(): Promise<void> {
    if (this.pending.length > 0) this.flush(false);
    await this.chain;
    if (this.failure) throw this.failure.error;
  }

  close(): void {
    this.active = false;
  }
}
