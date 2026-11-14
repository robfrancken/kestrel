import { suiteError } from '@suite/contracts';
import type { SshSession } from '@suite/ssh';

import { shellQuote } from '#core/util/shell-quote';
import { readOutput, refuseCut, type ReadOutput } from './remote';

// A read-only script run on a Server with `bash -c`, whatever the login's shell (the probe's and the audit's): its
// stdout, up to `maxOutputBytes`, within a deadline, stopping when its caller cancels (review of #273). A read the
// session cut is refused, or for a reader that can use it, reported with its whole lines (readOutput).

export interface ReadOptions {
  /** The read's name: "probe" gives "Could not probe the server" and "The probe was cancelled". */
  name: string;
  timeoutMs: number;
  maxOutputBytes: number;
}

/**
 * The script's stdout: TOOL_FAILED (never the server's stderr, which can echo what it shouldn't) when it exits
 * non-zero or printed more than `maxOutputBytes` (refuseCut), TIMEOUT past `timeoutMs`, CANCELLED when `signal` aborts.
 */
export async function runRead(
  session: SshSession,
  script: string,
  options: ReadOptions,
  signal?: AbortSignal,
): Promise<string> {
  const output = await runReadOutput(session, script, options, signal);
  refuseCut(output, `Could not ${options.name} the server`);
  return output.stdout;
}

/** runRead, answering a cut stdout as its whole lines with `truncated` set, instead of refusing it. */
export function runReadOutput(
  session: SshSession,
  script: string,
  { name, timeoutMs, maxOutputBytes }: ReadOptions,
  signal?: AbortSignal,
): Promise<ReadOutput> {
  return withDeadline({ name, timeoutMs }, signal, async (stop) => {
    const result = await session.exec(`bash -c ${shellQuote(script)}`, { maxOutputBytes, signal: stop });
    if (result.code !== 0)
      throw suiteError('TOOL_FAILED', `Could not ${name} the server (exit ${result.code ?? 'signal'}).`);
    return readOutput(result);
  });
}

/**
 * `read` with a signal that aborts past `timeoutMs` or when `signal` does: TIMEOUT or CANCELLED (named by `name`)
 * instead of whatever the aborted read threw.
 */
export async function withDeadline<T>(
  { name, timeoutMs }: Pick<ReadOptions, 'name' | 'timeoutMs'>,
  signal: AbortSignal | undefined,
  read: (stop: AbortSignal) => Promise<T>,
): Promise<T> {
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), timeoutMs);
  const stop = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal;
  try {
    return await read(stop);
  } catch (error) {
    if (signal?.aborted) throw suiteError('CANCELLED', `The ${name} was cancelled.`);
    if (deadline.signal.aborted)
      throw suiteError('TIMEOUT', `The server didn’t answer the ${name} within ${timeoutMs / 1000} s.`, {
        retryable: true,
      });
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
