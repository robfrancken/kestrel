import {
  stricterRung,
  type DeployHistoryEntry,
  type DeployRun,
  type DeployRungInfo,
  type DeployTimelineGate,
  type ReleaseGateRequest,
  type ReleaseGateResult,
} from '@suite/contracts';

// The review gate, deploy's side (deploy design §3.6, deploy Phase 2 plan §3.10, WP 15.8). Deploy asks the shared
// release-gate registry about the one commit a run ships, never GitHub itself. A gate only ever raises the rung: a
// `required` gate that isn't approved (unknown, unreachable and rate-limited included) raises it to `typed` and needs
// a reason the timeline records; an advisory one only informs. Nothing here can lower a rung or skip a gate.

/** A result that holds the deploy back: any that isn't approved, but an advisory one (a mode not known counts). */
const unmet = (result: Pick<ReleaseGateResult, 'mode' | 'state'>): boolean =>
  result.mode !== 'advisory' && result.state !== 'approved';

/** The results that aren't met: every one not approved whose mode isn't advisory (review of #309: fail-safe). */
export const unmetGates = (results: ReleaseGateResult[]): ReleaseGateResult[] => results.filter(unmet);

/**
 * What stands for the gates when there is no commit to ask about (a releases deploy whose SHA isn't known, a tag on
 * the script strategy): unknown, so the deploy asks why, never a check of a branch's head instead.
 */
export const NO_COMMIT: ReleaseGateResult = {
  gate: 'deploy',
  mode: 'required',
  state: 'unknown',
  summary: 'No commit to check: no release gate can say this was signed off',
  link: null,
  data: {},
};

/** The rung with the gates' floor: `typed` at least when one isn't met, and then the gate is its source. */
export function gatedRung(rung: DeployRungInfo, results: ReleaseGateResult[]): DeployRungInfo {
  if (unmetGates(results).length === 0) return rung;
  const raised = stricterRung(rung.rung, 'typed');
  return raised === rung.rung ? rung : { rung: raised, source: 'gate', team: null };
}

/** What the approval adds to its summary, one line per result. */
export const gateLines = (results: ReleaseGateResult[]): string[] =>
  results.map((result) =>
    result.mode === 'advisory'
      ? `Release gate (advisory): ${result.summary}`
      : result.state === 'approved'
        ? `Release gate: ${result.summary}`
        : `Release gate not met (required): ${result.summary}`,
  );

/** What the timeline records: every result, an unmet required one as overridden with the user's reason. */
export const timelineGates = (results: ReleaseGateResult[], reason: string | null): DeployTimelineGate[] =>
  results.map(({ gate, mode, state }) => {
    const overridden = unmet({ mode, state });
    return { gate, mode, state, overridden, reason: overridden ? reason : null };
  });

/** Whether a run that made `releaseId` live succeeded, as the Server's history (any machine's runs) says. */
export const wasLive = (history: readonly DeployHistoryEntry[], releaseId: string): boolean =>
  history.some((entry) => entry.releaseId === releaseId && entry.outcome === 'succeeded');

const FULL_SHA = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

/**
 * What the gates are asked about: the one commit the run ships (every Server deploys the same SHA, deploy Phase 2
 * plan Q4). A releases deploy, or a rollback, is asked about its SHA only, and without one is `noCommit`. The script
 * strategy deploys its ref in place: a SHA is asked as one, any other ref as the branch it names (the request has no
 * kind for a tag: a tag can't resolve as a branch, so it reads unknown, never approved). A rollback to a release that
 * was live before (`liveBefore`) is exempt, null; one to a release that was never live is gated like a deploy (the
 * coordinator's decision, review of #309).
 */
export function gateRequest(
  run: Pick<DeployRun, 'projectId' | 'environmentKey' | 'kind' | 'strategy' | 'sha' | 'ref'>,
  liveBefore: boolean,
): ReleaseGateRequest | 'noCommit' | null {
  if (run.kind === 'rollback' && liveBefore) return null;
  const ask = (ref: ReleaseGateRequest['ref']): ReleaseGateRequest => ({
    projectId: run.projectId,
    environmentKey: run.environmentKey,
    ref,
  });
  if (run.sha !== null) return ask({ sha: run.sha });
  if (run.strategy === 'releases' || run.kind === 'rollback' || run.ref === null) return 'noCommit';
  return ask(FULL_SHA.test(run.ref) ? { sha: run.ref } : { branch: run.ref });
}
