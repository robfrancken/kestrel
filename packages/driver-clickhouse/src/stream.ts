import { parseError } from '@clickhouse/client-web';
import { suiteError } from '@suite/contracts';

// Reads a JSONCompactEachRowWithProgress answer (WP 5.5 plan §2.6, step 5): one JSON object per line, `meta` once
// before the first `row`, `progress` at any point, `totals`, `min` and `max` when asked for, and `exception` when the
// statement fails after the answer started. Bytes are decoded as a stream of UTF-8 and split at `\n`: JSON escapes a
// newline inside a value, so a raw one always ends a line. The line cap is chFetch's (fetch.ts). A handler that returns
// a promise is awaited before the next line is read, so a slow consumer slows the server down too: backpressure.

export interface ColumnSpec {
  name: string;
  type: string;
}

export interface LineHandlers {
  meta(columns: ColumnSpec[]): void;
  row(values: unknown[]): void | Promise<void>;
  progress(progress: Record<string, string>): void;
  /** `totals`, `min` or `max`, with its values. */
  extra(kind: 'totals' | 'min' | 'max', values: unknown[]): void;
}

const IGNORED = new Set(['rows_before_limit_at_least', 'rows_before_aggregation']);

const unreadable = () => suiteError('QUERY_ERROR', 'The server’s answer couldn’t be read.');

/** The server's error text as client-web parses it: a ClickHouseError with its code, or an Error with the text. */
const serverError = (text: string): Error => parseError(text);

function dispatch(line: string, handlers: LineHandlers): void | Promise<void> {
  if (line.startsWith('Code: ')) throw serverError(line);
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    throw unreadable();
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw unreadable();
  const entries = Object.entries(parsed);
  const [key, value] = entries[0] ?? [];
  if (entries.length !== 1 || key === undefined) throw unreadable();
  if (key === 'row' && Array.isArray(value)) return handlers.row(value);
  if (key === 'meta' && Array.isArray(value)) {
    const columns = value.map((column: unknown) => {
      const { name, type } = (column ?? {}) as { name?: unknown; type?: unknown };
      if (typeof name !== 'string' || typeof type !== 'string') throw unreadable();
      return { name, type };
    });
    return handlers.meta(columns);
  }
  if (key === 'progress' && typeof value === 'object' && value !== null)
    return handlers.progress(value as Record<string, string>);
  if ((key === 'totals' || key === 'min' || key === 'max') && Array.isArray(value))
    return handlers.extra(key, value);
  if (key === 'exception' && typeof value === 'string') throw serverError(value);
  if (IGNORED.has(key)) return;
  throw unreadable();
}

/** Reads `body` to its end. Rejects with the server's error, or with the stream's own (an abort, the line cap). */
export async function readLines(body: ReadableStream<Uint8Array>, handlers: LineHandlers): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      const text = decoder.decode(value, { stream: !done });
      pending += text;
      // A long line comes in many chunks: split only when one ends a line.
      if (!done && !text.includes('\n')) continue;
      const lines = pending.split('\n');
      pending = done ? '' : (lines.pop() ?? '');
      for (const line of lines) {
        if (line.trim() === '') continue;
        const waiting = dispatch(line, handlers);
        if (waiting !== undefined) await waiting;
      }
      if (done) return;
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
}
