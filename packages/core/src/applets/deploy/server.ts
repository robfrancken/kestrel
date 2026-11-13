import {
  DEPLOY_HISTORY_MAX,
  DEPLOY_LOG_CHUNK_MAX_BYTES,
  DEPLOY_RELEASES_MAX,
  type DeployHistoryEntry,
  type DeployRelease,
} from '@suite/contracts';
import type { SshSession } from '@suite/ssh';

import { redact } from '#core/server/logger';
import { assign, runRemote } from '#core/servers/remote';
import type { ServerDeployState } from './runner/types';
import { isContinuation } from './text';

// What a Server's deploy folder says (deploy applet design §3.3, §3.8; DEPLOY-10, DEPLOY-13): its releases and the
// team's history from every machine, and a run's log by byte offset (`tail -c`). The log is masked on the server and
// redacted here, but it is the server's own output: it goes to the asking window, never to the core's log.

/** The log read's first line, so the deploy applet's tests can tell it apart. */
export const LOG_HEADER = '# deploy log (read-only)';

/** The first `max` items, saying whether there were more (or, at the runner's own cap, may have been). */
const bounded = <T>(items: readonly T[], max: number): { items: T[]; truncated: boolean } => ({
  items: items.slice(0, max),
  truncated: items.length >= max,
});

/** deploy.releases.list from the runner's read of the metadata folder. */
export function releasesView(state: ServerDeployState): {
  current: string | null;
  releases: { items: DeployRelease[]; truncated: boolean };
  history: { items: DeployHistoryEntry[]; truncated: boolean };
} {
  const releases = state.releases.map((release): DeployRelease => ({
    ...release,
    current: release.releaseId === state.current,
  }));
  return {
    current: state.current,
    releases: {
      items: releases.slice(0, DEPLOY_RELEASES_MAX),
      truncated: releases.length > DEPLOY_RELEASES_MAX,
    },
    history: bounded(state.history, DEPLOY_HISTORY_MAX),
  };
}

/** The log's size, then up to `max` bytes from `offset` as base64 (so no byte is lost to decoding). */
export function logScript(runDir: string, offset: number, max: number): string {
  return [
    LOG_HEADER,
    assign('F', `${runDir}/log`),
    `s=$(wc -c < "$F" 2>/dev/null | tr -d ' ')`,
    `printf '%s\\n' "\${s:-0}"`,
    `tail -c +${offset + 1} -- "$F" 2>/dev/null | head -c ${max} | base64 | tr -d '\\n'`,
  ].join('\n');
}

/**
 * deploy.runs.log: at most DEPLOY_LOG_CHUNK_MAX_BYTES from `offset`, ending on a whole character, so `nextOffset` is
 * where the next call starts. `final`: the run has ended, so its log won't grow.
 */
export async function readLog(
  session: SshSession,
  runDir: string,
  offset: number,
  final: boolean,
): Promise<{ text: string; nextOffset: number; complete: boolean }> {
  const output = await runRemote(
    session,
    logScript(runDir, offset, DEPLOY_LOG_CHUNK_MAX_BYTES),
    'read the log',
    {
      maxOutputBytes: 2 * DEPLOY_LOG_CHUNK_MAX_BYTES,
    },
  );
  const [sizeLine = '0', encoded = ''] = output.split('\n');
  const size = Number(sizeLine.trim()) || 0;
  const start = Math.min(offset, size);
  const bytes = Buffer.from(encoded.trim(), 'base64');
  // A character cut at the chunk's end starts the next chunk instead.
  let end = bytes.length;
  if (start + end < size) {
    let lead = end - 1;
    while (lead >= 0 && isContinuation(bytes[lead])) lead--;
    const first = lead >= 0 ? (bytes[lead] as number) : 0;
    const length = first >= 0xf0 ? 4 : first >= 0xe0 ? 3 : first >= 0xc0 ? 2 : 1;
    if (lead >= 0 && lead + length > end) end = lead;
  }
  const nextOffset = start + end;
  return {
    text: redact(bytes.subarray(0, end).toString('utf8')) as string,
    nextOffset,
    complete: final && nextOffset >= size,
  };
}
