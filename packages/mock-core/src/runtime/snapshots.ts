import {
  suiteError,
  type PreviewRequiredData,
  type RowsDiff,
  type Snapshot,
  type SnapshotAction,
  type SnapshotPlan,
} from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import { MOCK_DIFF, MOCK_DIFF_ID } from '../fixtures/snapshots';
import { sha256Hex } from './hash';
import { requireApproval } from './protection';
import { build, type Built } from './snapshot-plans';
import { storeOf } from './snapshot-targets';
import type { MockState } from './state';

// snapshots.* in the mock (capture and snapshot design §9–§14): the twin of WPs 13.19a–c, without databases to copy.
// A plan lists the statements and tool runs the core would use; apply rebuilds it, refuses PREVIEW_REQUIRED when it
// changed, asks the safety ladder (§12), then records the change at once and plays the job's progress. Snapshots live
// in memory only. One step diff is seeded (MOCK_DIFF_ID).

export function listSnapshots(
  mock: MockState,
  filter: { connectionId?: string; siteId?: string },
): Snapshot[] {
  return [...storeOf(mock).snapshots.values()]
    .filter(
      (s) =>
        (filter.connectionId === undefined || s.connectionId === filter.connectionId) &&
        (filter.siteId === undefined || s.siteId === filter.siteId),
    )
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
    .slice(0, 500)
    .map((s) => structuredClone(s));
}

export async function planSnapshot(mock: MockState, action: SnapshotAction): Promise<SnapshotPlan> {
  const newId = mock.id();
  const { plan } = build(mock, action, newId);
  const planId = `snap_plan_${mock.id()}`;
  storeOf(mock).plans.set(planId, {
    action: structuredClone(action),
    newId,
    hash: await sha256Hex(JSON.stringify(plan)),
  });
  return { planId, ...plan };
}

export async function applySnapshot(
  mock: MockState,
  planId: string,
  origin: OriginPort,
): Promise<{ jobId: string }> {
  const stored = storeOf(mock).plans.get(planId);
  storeOf(mock).plans.delete(planId);
  const stale = (reason: PreviewRequiredData['reason'], target: string) =>
    suiteError('PREVIEW_REQUIRED', 'The plan changed since it was made: plan it again', {
      data: { riskClass: 'write', target, reason } satisfies PreviewRequiredData,
    });
  if (!stored) throw stale('missing', planId);
  let built: Built;
  try {
    built = build(mock, stored.action, stored.newId);
  } catch {
    throw stale('mismatch', planId);
  }
  if ((await sha256Hex(JSON.stringify(built.plan))) !== stored.hash) throw stale('mismatch', planId);
  const { atLeast, ...request } = built.approval;
  await requireApproval(
    mock,
    { applet: 'database', ...request },
    origin,
    undefined,
    atLeast ? { atLeast } : {},
  );
  const job = mock.jobs.start(origin, 'snapshot', {
    connectionId: built.connectionId,
    title: built.approval.summary,
    total: built.plan.estimateBytes ?? 1_000_000,
    unit: 'bytes',
    outputPath: null,
  });
  const changed = built.apply();
  if (changed) mock.events.broadcast('snapshots.changed', changed);
  return { jobId: job.jobId };
}

export function snapshotDiff(diffId: string): RowsDiff {
  if (diffId !== MOCK_DIFF_ID) throw suiteError('NOT_FOUND', 'That diff is no longer kept');
  return structuredClone(MOCK_DIFF);
}
