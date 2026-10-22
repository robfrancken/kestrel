import {
  DEPLOY_LOG_CHUNK_MAX_BYTES,
  suiteError,
  type DeployRun,
  type DeployRunSummary,
} from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import { projectRecord } from '#mock-core/runtime/projects';
import type { MockState } from '#mock-core/runtime/state';
import { logChunk, refusal } from './refusals';
import { isFinal, runView, summaryOf } from './stage';
import { deployStore, type RunRecord } from './store';

// The mock's run records (deploy applet design §3.8–§3.9): finding and keeping them, and the read-only methods that
// page, watch and read them. runs.ts drives them through their states.

const newestFirst = (a: RunRecord, b: RunRecord): number =>
  b.run.startedAt.localeCompare(a.run.startedAt) || b.seq - a.seq;

/**
 * A page of `items` after the one whose id is `cursor`, and the cursor of the next page; INVALID_INPUT `cursorExpired`
 * when `cursor` is no longer one of them (pruned, or another list's).
 */
export function cursorPage<T>(
  items: readonly T[],
  idOf: (item: T) => string,
  { cursor, limit }: { cursor?: string; limit: number },
): { page: T[]; nextCursor: string | null } {
  let start = 0;
  if (cursor !== undefined) {
    const at = items.findIndex((item) => idOf(item) === cursor);
    if (at === -1) throw refusal('INVALID_INPUT', 'cursorExpired', 'That cursor is no longer valid');
    start = at + 1;
  }
  const page = items.slice(start, start + limit);
  const last = page.at(-1);
  return { page, nextCursor: last !== undefined && start + limit < items.length ? idOf(last) : null };
}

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
  const { page, nextCursor } = cursorPage(runs, (record) => record.run.deployId, params);
  return { runs: page.map((record) => summaryOf(mock, record.run)), nextCursor };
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
  return logChunk(record.log, offset, DEPLOY_LOG_CHUNK_MAX_BYTES, isFinal(record.run.state));
}
