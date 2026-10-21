import { randomBytes } from 'node:crypto';

import { suiteError } from '@suite/contracts';
import type { SshSession } from '@suite/ssh';

import { shellQuote } from '#core/util/shell-quote';

// The deploy service's own commands on a Server (checks and log reads; the runner has its own): each is a bash script
// whose values are shellQuote'd assignments, run with `bash -c` whatever the account's login shell is. Their output is
// framed with a random marker per call, so a login banner or a profile's echo is never read as a result.

/** `bash -c '<script>'`. */
export const bashCommand = (script: string): string => `bash -c ${shellQuote(script)}`;

/** `NAME='value'`: a value the script reads only as "$NAME". */
export const assign = (name: string, value: string): string => `${name}=${shellQuote(value)}`;

export const newMarker = (): string => randomBytes(16).toString('hex');

/**
 * Runs `script` on the Server and answers its stdout; TOOL_FAILED (naming `what`, never the server's stderr, which can
 * echo what it shouldn't) when it exits non-zero.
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
  return result.stdout;
}

/** The marker-framed lines of `output` (`\x1e<marker>\x1f<field>\x1f<field>…`), as their fields. */
export function framedLines(output: string, marker: string): string[][] {
  const prefix = `\x1e${marker}\x1f`;
  return output
    .split('\n')
    .filter((line) => line.startsWith(prefix))
    .map((line) => line.slice(prefix.length).split('\x1f'));
}
