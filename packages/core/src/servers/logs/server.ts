import { DEPLOY_LOG_READ_MAX_BYTES, type DeployLogRead } from '@suite/contracts';
import type { SshProcess, SshSession } from '@suite/ssh';

import { bashCommand, newMarker, refuseCut, runRemote, withSignal } from '../remote';
import {
  CHECK_OUTPUT_MAX,
  checkScript,
  followScript,
  parseCheck,
  parseRead,
  READ_OUTPUT_MAX,
  readScript,
  readWindow,
  type CheckedSource,
  type LogSource,
} from './scripts';

// The log scripts over a session to the Server (deploy Phase 4 plan §3.2): the check, a read, and a follow's process,
// each with its own marker. The caller opens and closes the session, and names the logs root may read (`rootLogs`, its
// applet's own pattern).

/** Whether each source can be read, by one check script. */
export async function checkSources<Source extends LogSource>(
  session: SshSession,
  { sources, rootLogs, signal }: { sources: readonly Source[]; rootLogs: RegExp; signal?: AbortSignal },
): Promise<CheckedSource<Source>[]> {
  const marker = newMarker();
  const output = await runRemote(session, checkScript({ marker, sources, rootLogs }), 'check the logs', {
    ...withSignal(signal),
    maxOutputBytes: CHECK_OUTPUT_MAX,
  });
  return parseCheck(output, marker, sources);
}

interface ReadInput {
  source: CheckedSource;
  envFile: string;
  rootLogs: RegExp;
  before?: number | undefined;
  signal?: AbortSignal;
}

/** The window of an available source that ends at `before` (absent: the end of the file as the check found it). */
export async function readSource(session: SshSession, input: ReadInput): Promise<DeployLogRead> {
  let read = await readOnce(session, input, DEPLOY_LOG_READ_MAX_BYTES);
  // A window the session cut would lose its last lines for good, as the next page ends at its `from`. It is read again,
  // ending at the same place, with a quarter of the bytes, and refused when that is cut too.
  if (read.result?.truncated === true)
    read = await readOnce(session, input, Math.floor(DEPLOY_LOG_READ_MAX_BYTES / 4));
  const { window, marker, result } = read;
  if (result === null) return { lines: [], from: window.start, atStart: window.start === 0 };
  refuseCut(result, 'Could not read the log on the server');
  return parseRead(result, marker, window);
}

/** One read of the window that ends at `before`, of at most `maxBytes`; no result when the window is empty. */
async function readOnce(session: SshSession, input: ReadInput, maxBytes: number) {
  const window = readWindow(input.source.size, input.before, maxBytes);
  const marker = newMarker();
  if (window.bytes === 0) return { window, marker, result: null };
  const { source, envFile, rootLogs } = input;
  const result = await session.exec(bashCommand(readScript({ marker, source, window, envFile, rootLogs })), {
    ...withSignal(input.signal),
    maxOutputBytes: READ_OUTPUT_MAX,
  });
  return { window, marker, result };
}

/** A follow of an available source from its end: its output is the source's new lines; ending stdin stops it. */
export function startFollow(
  session: SshSession,
  input: { source: CheckedSource; envFile: string; rootLogs: RegExp },
): Promise<SshProcess> {
  return session.spawn(bashCommand(followScript({ marker: newMarker(), ...input })));
}
