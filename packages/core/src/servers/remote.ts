import { randomBytes } from 'node:crypto';

import { suiteError } from '@suite/contracts';
import type { SshExecResult, SshSession } from '@suite/ssh';

import { shellQuote } from '#core/util/shell-quote';

// The core's own commands on a Server (deploy's checks and its jobs' helpers, and the log reads every applet shares; the
// deploy runner has its own): each is a bash script whose values are shellQuote'd assignments, run with `bash -c`
// whatever the account's login shell is. Their output is framed with a random marker per call, so a login banner or a
// profile's echo is never read as a result.

/** `bash -c '<script>'`. */
export const bashCommand = (script: string): string => `bash -c ${shellQuote(script)}`;

/** `NAME='value'`: a value the script reads only as "$NAME". */
export const assign = (name: string, value: string): string => `${name}=${shellQuote(value)}`;

export const newMarker = (): string => randomBytes(16).toString('hex');

/** exec's options with the RPC's signal, when there is one. */
export const withSignal = (signal?: AbortSignal): { signal?: AbortSignal } =>
  signal === undefined ? {} : { signal };

/**
 * A script made of a static library: its header line (which the applets' fake servers tell it by), the
 * shellQuote'd assignments the library reads, the library's text, and the one function it calls.
 */
export const libraryScript = (header: string, assignments: string[], library: string, call: string): string =>
  [header, ...assignments, library.trimEnd(), call, ''].join('\n');

/**
 * What a read printed, as the core may parse it: when the session cut stdout at its `maxOutputBytes` (`truncated`),
 * only its whole lines, so a frame the cut shortened is never taken for a whole one.
 */
export interface ReadOutput {
  stdout: string;
  truncated: boolean;
}

export function readOutput(result: SshExecResult): ReadOutput {
  if (result.truncated !== true) return { stdout: result.stdout, truncated: false };
  return { stdout: result.stdout.slice(0, result.stdout.lastIndexOf('\n') + 1), truncated: true };
}

/**
 * Refuses a read the session cut: TOOL_FAILED after `failed`, the read's own "Could not …". Its frames may stop short
 * of what the script printed, and a cursor parsed from them pass bytes that never came. A reader that can read less
 * (the log reads) or make do with whole lines (the audit) takes readOutput instead.
 */
export function refuseCut(read: Pick<ReadOutput, 'truncated'> | SshExecResult, failed: string): void {
  if (read.truncated === true)
    throw suiteError('TOOL_FAILED', `${failed}: the server’s answer was longer than the read takes.`);
}

/**
 * Runs `script` on the Server and answers its stdout; TOOL_FAILED (naming `what`, never the server's stderr, which can
 * echo what it shouldn't) when it exits non-zero, or printed more than `maxOutputBytes` (refuseCut).
 */
export async function runRemote(
  session: SshSession,
  script: string,
  what: string,
  options: { signal?: AbortSignal; maxOutputBytes?: number } = {},
): Promise<string> {
  const result = await session.exec(bashCommand(script), options);
  if (result.code !== 0)
    throw suiteError('TOOL_FAILED', `Could not ${what} on the server (exit ${result.code ?? 'signal'}).`);
  refuseCut(result, `Could not ${what} on the server`);
  return result.stdout;
}

/**
 * Runs `script` on the Server with `input` on its stdin and answers its exit code. The command line holds only the
 * script: `input` (a script to upload, or `.env` values) never reaches argv, so no process list on the Server shows it.
 */
export async function runWithInput(
  session: SshSession,
  script: string,
  input: string | Buffer,
  signal?: AbortSignal,
): Promise<number | null> {
  const remote = await session.spawn(bashCommand(script), withSignal(signal));
  // The input may still be streaming in when a failed command closes the channel.
  remote.stdin.on('error', () => undefined);
  remote.stdout.resume();
  remote.stderr.resume();
  remote.stdin.end(input);
  return (await remote.exited).code;
}

/** `use` with a session to the Server, closed after. */
export async function withSession<T>(
  open: () => Promise<SshSession>,
  use: (session: SshSession) => Promise<T>,
): Promise<T> {
  const session = await open();
  try {
    return await use(session);
  } finally {
    await session.close();
  }
}
