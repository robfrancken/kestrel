import type { Logger } from '#core/services';
import { cutUtf8 } from '../util/utf8';

// A driver's stderr (WP 5.1 §3.2.4): a log, never protocol. Each line is redacted with the secrets the driver was
// given, then cut at 8 KiB (redacting first, so a secret across the cut never shows in part: review of #493, L1), and
// logged at info with the driver's id. At most 200 lines and 256 KiB are kept per 10 s (L2); then one line says how
// many were dropped, so a driver that floods stderr costs a bounded log.

export const STDERR_LINE_MAX_BYTES = 8 * 1024;
export const STDERR_LINES_PER_WINDOW = 200;
export const STDERR_WINDOW_MS = 10_000;
export const STDERR_BYTES_PER_WINDOW = 256 * 1024;

export interface StderrLog {
  push(chunk: Uint8Array | string): void;
  /** The stream ended: logs a last line without a newline, and the dropped count. */
  end(): void;
}

export function createStderrLog(opts: {
  driverId: string;
  logger: Logger;
  redact: (text: string) => string;
  /** The longest secret held, in characters: a line is kept that far past the cut, so redaction sees it whole. */
  longestSecret?: () => number;
  now?: () => number;
}): StderrLog {
  const now = opts.now ?? Date.now;
  const decoder = new TextDecoder();
  /** The line so far; past the cap, the rest of it is dropped until its newline. */
  let partial = '';
  let windowStart = now();
  let kept = 0;
  let keptBytes = 0;
  let dropped = 0;

  const write = (line: string): void =>
    opts.logger.info('External driver stderr', { driver: opts.driverId, line });

  const reportDropped = (): void => {
    if (dropped === 0) return;
    write(`${dropped} stderr lines dropped`);
    dropped = 0;
  };

  function line(text: string): void {
    if (now() - windowStart >= STDERR_WINDOW_MS) {
      reportDropped();
      windowStart = now();
      kept = 0;
      keptBytes = 0;
    }
    const cut = cutUtf8(opts.redact(text.endsWith('\r') ? text.slice(0, -1) : text), STDERR_LINE_MAX_BYTES);
    const bytes = Buffer.byteLength(cut);
    if (kept >= STDERR_LINES_PER_WINDOW || keptBytes + bytes > STDERR_BYTES_PER_WINDOW) {
      dropped++;
      return;
    }
    kept++;
    keptBytes += bytes;
    write(cut);
  }

  /** Adds text to the current line: the cap, a secret's length past it, and a little for a cut character. */
  const append = (text: string): void => {
    const room = STDERR_LINE_MAX_BYTES + (opts.longestSecret?.() ?? 0) + 4;
    if (partial.length < room) partial += text.slice(0, room - partial.length);
  };

  return {
    push(chunk) {
      const text = typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
      const pieces = text.split('\n');
      const last = pieces.pop() ?? '';
      for (const piece of pieces) {
        append(piece);
        line(partial);
        partial = '';
      }
      append(last);
    },
    end() {
      append(decoder.decode());
      if (partial !== '') line(partial);
      partial = '';
      reportDropped();
    },
  };
}
