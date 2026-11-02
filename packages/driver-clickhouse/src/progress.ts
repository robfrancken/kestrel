import type { QueryProgress } from '@suite/contracts';

// Progress (WP 5.5 plan §2.9): each `progress` line's counters, as strings, read into QueryProgress; a throttle that
// passes at most one every 250 ms on to `onProgress` and always the last one at the end; and the notice for a statement
// that read rows for more than a second (§2.6, step 8).

export const PROGRESS_INTERVAL_MS = 250;

const count = (value: unknown): number => {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : 0;
};

export function progressOf(line: Record<string, unknown>): QueryProgress {
  const total = count(line.total_rows_to_read);
  return {
    readRows: count(line.read_rows),
    readBytes: count(line.read_bytes),
    totalRows: total === 0 ? null : total,
    elapsedMs: Math.round(count(line.elapsed_ns) / 1e6),
  };
}

export class ProgressThrottle {
  private last: QueryProgress | null = null;
  private sent: QueryProgress | null = null;
  private sentAt = -Infinity;

  constructor(
    private readonly onProgress: ((progress: QueryProgress) => void) | undefined,
    private readonly now: () => number = () => Date.now(),
  ) {}

  get latest(): QueryProgress | null {
    return this.last;
  }

  push(progress: QueryProgress): void {
    this.last = progress;
    const now = this.now();
    if (now - this.sentAt < PROGRESS_INTERVAL_MS) return;
    this.sentAt = now;
    this.send(progress);
  }

  /** The last progress, unless it went out already. */
  flush(): void {
    if (this.last !== null && this.last !== this.sent) this.send(this.last);
  }

  private send(progress: QueryProgress): void {
    this.sent = progress;
    this.onProgress?.(progress);
  }
}

const UNITS = ['bytes', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];

export function bytesText(bytes: number): string {
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit++;
  }
  return unit === 0 ? `${bytes} bytes` : `${value.toFixed(1)} ${UNITS[unit]}`;
}

/** "Read 1,234,567 rows (12.3 MiB) in 1.5 s.", for a statement that read rows for more than a second. */
export function readNotice(progress: QueryProgress | null): string | null {
  if (progress === null || progress.readRows === 0 || progress.elapsedMs <= 1000) return null;
  const rows = progress.readRows.toLocaleString('en-US');
  return `Read ${rows} ${progress.readRows === 1 ? 'row' : 'rows'} (${bytesText(progress.readBytes)}) in ${(progress.elapsedMs / 1000).toFixed(1)} s.`;
}
