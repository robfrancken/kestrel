import {
  DEPLOY_LOG_CHUNK_MAX_BYTES,
  suiteError,
  type DeployRun,
  type DeployRunSummary,
} from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import { projectRecord } from '#mock-core/runtime/projects';
import type { MockState } from '#mock-core/runtime/state';
import { refusal } from './refusals';
import { isFinal, runView, summaryOf } from './stage';
import { deployStore, type RunRecord } from './store';

// The mock's run records (deploy applet design §3.8–§3.9): finding and keeping them, and the read-only methods that
// page, watch and read them. runs.ts drives them through their states.

const newestFirst = (a: RunRecord, b: RunRecord): number =>
  b.run.startedAt.localeCompare(a.run.startedAt) || b.seq - a.seq;

export function runRecord(mock: MockState, deployId: string): RunRecord {
  const record = deployStore(mock).runs.get(deployId);
  if (!record) throw suiteError('NOT_FOUND', `Deploy ${deployId} not found`);
  return record;
}

/** Keeps a run, pruning the Project's oldest finished ones beyond deploy.historyLimit. */
export function addRun(mock: MockState, record: RunRecord): void {
  const store = deployStore(mock);
  record.seq = ++store.seq;
  store.runs.set(record.run.deployId, record);
  const mine = [...store.runs.values()]
    .filter((r) => r.run.projectId === record.run.projectId)
    .sort(newestFirst);
  for (const old of mine.slice(mock.settings['deploy.historyLimit']))
    if (isFinal(old.run.state)) store.runs.delete(old.run.deployId);
}

export function listRuns(
  mock: MockState,
  params: { projectId: string; environmentKey?: string; cursor?: string; limit: number },
): { runs: DeployRunSummary[]; nextCursor: string | null } {
  projectRecord(mock, params.projectId);
  const runs = [...deployStore(mock).runs.values()]
    .filter(
      ({ run }) =>
        run.projectId === params.projectId &&
        (params.environmentKey === undefined || run.environmentKey === params.environmentKey),
    )
    .sort(newestFirst);
  let start = 0;
  if (params.cursor !== undefined) {
    const at = runs.findIndex((record) => record.run.deployId === params.cursor);
    if (at === -1) throw refusal('INVALID_INPUT', 'cursorExpired', 'That cursor is no longer valid');
    start = at + 1;
  }
  const page = runs.slice(start, start + params.limit);
  const last = page.at(-1);
  return {
    runs: page.map((record) => summaryOf(mock, record.run)),
    nextCursor: last !== undefined && start + params.limit < runs.length ? last.run.deployId : null,
  };
}

/** deploy.runs.recent: this machine's newest runs across Projects, for Home (deploy Phase 2 plan §3.9). */
export function recentRuns(mock: MockState, limit: number): { runs: DeployRunSummary[] } {
  const runs = [...deployStore(mock).runs.values()].sort(newestFirst).slice(0, limit);
  return { runs: runs.map((record) => summaryOf(mock, record.run)) };
}

/** The newest run of a Project environment, for its target. */
export function lastRun(mock: MockState, projectId: string, environmentKey: string): DeployRunSummary | null {
  const newest = [...deployStore(mock).runs.values()]
    .filter(({ run }) => run.projectId === projectId && run.environmentKey === environmentKey)
    .sort(newestFirst)[0];
  return newest ? summaryOf(mock, newest.run) : null;
}

export const getRun = (mock: MockState, deployId: string): DeployRun =>
  runView(mock, runRecord(mock, deployId).run);

export function watchRun(mock: MockState, deployId: string, origin: OriginPort, on: boolean): void {
  const { watchers } = runRecord(mock, deployId);
  if (on) watchers.set(origin.id, origin);
  else watchers.delete(origin.id);
}

/**
 * deploy.runs.log: the log from a byte offset, at most DEPLOY_LOG_CHUNK_MAX_BYTES, cut on a character boundary. The
 * mock keeps one log per run, which every Server of it shares; a Server that isn't the run's is NOT_FOUND `notLinked`.
 */
export function runLog(
  mock: MockState,
  params: { deployId: string; offset: number; serverId?: string },
): { text: string; nextOffset: number; complete: boolean } {
  const { deployId, offset, serverId } = params;
  const record = runRecord(mock, deployId);
  if (serverId !== undefined && !record.legs.some((leg) => leg.serverId === serverId))
    throw refusal('NOT_FOUND', 'notLinked', `Deploy ${deployId} didn’t run on that Server`);
  const bytes = new TextEncoder().encode(record.log);
  const start = Math.min(offset, bytes.length);
  let end = Math.min(bytes.length, start + DEPLOY_LOG_CHUNK_MAX_BYTES);
  while (end > start && end < bytes.length && (bytes[end]! & 0xc0) === 0x80) end--;
  return {
    text: new TextDecoder().decode(bytes.subarray(start, end)),
    nextOffset: end,
    complete: isFinal(record.run.state) && end >= bytes.length,
  };
}
