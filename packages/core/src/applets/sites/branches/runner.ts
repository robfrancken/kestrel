import { isSuiteError, type BranchRunOutcome, type BranchStepState } from '@suite/contracts';

// Local sites design §9.1 and the review of #143: a run goes through its steps in order and tells each one's state.
// A failure stops at its step: the detail is the core's own message (an exit code, a missing tool), never a tool's
// output, with any URL credentials redacted. A cancel stops the running step's process and keeps what was done.

export interface RunStep {
  id: string;
  /** Does the step; resolves `{ skipped }` saying why when there was nothing to do. */
  run(signal: AbortSignal): Promise<{ skipped: string } | undefined>;
}

export interface RunHooks {
  progress(step: string, state: BranchStepState, detail?: string): void;
  /** The step the run is at now, for `branch.run`. */
  at(step: string, state: 'running'): void;
}

const MAX_DETAIL = 4096;

/** What a failed step says: a SuiteError's message, which the core writes, with URL credentials redacted. */
export function stepDetail(error: unknown): string {
  if (!isSuiteError(error)) return 'The step failed';
  return error.message.replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]*@/gi, '$1***@').slice(0, MAX_DETAIL);
}

export async function runSteps(
  steps: readonly RunStep[],
  hooks: RunHooks,
  signal: AbortSignal,
): Promise<{ outcome: Exclude<BranchRunOutcome, 'ok'>; step: string } | { outcome: 'ok' }> {
  for (const step of steps) {
    if (signal.aborted) return { outcome: 'cancelled', step: step.id };
    hooks.at(step.id, 'running');
    hooks.progress(step.id, 'running');
    try {
      const result = await step.run(signal);
      if (signal.aborted) throw new Error('cancelled');
      if (result) hooks.progress(step.id, 'skipped', result.skipped);
      else hooks.progress(step.id, 'done');
    } catch (error) {
      if (signal.aborted) {
        hooks.progress(step.id, 'failed', 'Cancelled');
        return { outcome: 'cancelled', step: step.id };
      }
      hooks.progress(step.id, 'failed', stepDetail(error));
      return { outcome: 'failed', step: step.id };
    }
  }
  return { outcome: 'ok' };
}
