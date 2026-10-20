import { CODE_APPLY_WINDOW_MS, suiteError } from '@suite/contracts';

import type { OriginPort } from '#core/services';
import { rolledBackCleanly, type RunRecords } from './records';
import type { LaunchRequest } from './runs';
import { targetIdentity, type CodeRunParams, type RunPlan } from './targets';

// code.apply (query-lens design §5.5 as amended): reruns a reviewed Dry run from the core's record of it (its code,
// scratchpad and environment, never the editor's) as an Apply, which commits only writes equal to the dry run's. Its
// approval carries the hash of the preview the dry run registered.

export interface ApplyDeps {
  records: RunRecords;
  plan(params: CodeRunParams): Promise<RunPlan>;
  launch(request: LaunchRequest, origin: OriginPort, signal: AbortSignal): Promise<{ runId: string }>;
  now?: () => number;
}

export async function applyDryRun(
  deps: ApplyDeps,
  runId: string,
  origin: OriginPort,
  signal: AbortSignal,
): Promise<{ runId: string }> {
  const now = deps.now ?? Date.now;
  const dryRun = deps.records.get(runId);
  if (dryRun === null || (dryRun.finishedAt !== null && now() - dryRun.finishedAt > CODE_APPLY_WINDOW_MS))
    throw suiteError('NOT_FOUND', `No dry run ${runId} to apply`, { hint: 'Dry-run again.' });
  const refuse = (message: string, hint: string) => suiteError('INVALID_INPUT', message, { hint });
  if (dryRun.level !== 'dryRun')
    throw refuse(`Run ${runId} wasn’t a dry run`, 'Only a dry run can be applied.');
  if (dryRun.outcome === null) throw refuse(`Dry run ${runId} is still running`, 'Wait for it to finish.');
  if (dryRun.outcome !== 'ok') throw refuse(`Dry run ${runId} didn’t finish ok`, 'Fix it and dry-run again.');
  const { writes } = dryRun;
  if (writes === null || writes.length === 0)
    throw refuse(`Dry run ${runId} made no writes`, 'There is nothing to apply.');
  if (!rolledBackCleanly(dryRun))
    throw refuse(`Dry run ${runId} didn’t roll back cleanly`, 'Fix it and dry-run again.');
  if (dryRun.applied) throw refuse(`Dry run ${runId} was already applied`, 'Dry-run again.');
  // Marked before the first await, so a second click can't commit the writes again; cleared when no Apply starts.
  dryRun.applied = true;
  try {
    const planned = await deps.plan(dryRun.params);
    if (targetIdentity(planned) !== dryRun.target.identity)
      throw refuse('The environment’s target changed since the dry run', 'Dry-run again.');
    return await deps.launch(
      {
        params: dryRun.params,
        planned,
        level: 'apply',
        dryRun: { runId: dryRun.runId, writes, previewHash: dryRun.previewHash },
      },
      origin,
      signal,
    );
  } catch (error) {
    dryRun.applied = false;
    throw error;
  }
}
