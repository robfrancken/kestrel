import type { IntrospectOptions, IntrospectionStatement } from './types';

const notify = (opts: IntrospectOptions, statement: IntrospectionStatement): void => {
  try {
    opts.onStatement?.(statement);
  } catch {
    // An observer must never break introspection.
  }
};

/**
 * Runs one catalog statement and reports it to `opts.onStatement` (SQL-12): its text, timing, row count or error.
 * Without an observer it only runs `run`. `rowCount` gets the statement's result, never per-row work.
 */
export async function reportStatement<T>(
  opts: IntrospectOptions | undefined,
  sql: string,
  run: () => Promise<T>,
  rowCount: (value: T) => number | null,
): Promise<T> {
  if (!opts?.onStatement) return run();
  const startedAt = new Date().toISOString();
  const started = performance.now();
  const durationMs = () => Math.round(performance.now() - started);
  try {
    const value = await run();
    notify(opts, {
      sql,
      startedAt,
      durationMs: durationMs(),
      status: 'ok',
      rowCount: rowCount(value),
      error: null,
    });
    return value;
  } catch (error) {
    const cancelled = (error as { code?: unknown } | null)?.code === 'CANCELLED';
    notify(opts, {
      sql,
      startedAt,
      durationMs: durationMs(),
      status: cancelled ? 'cancelled' : 'error',
      rowCount: null,
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}
