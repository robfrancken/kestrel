import {
  stricterRung,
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

/** The `required` results that aren't approved. */
export const unmetGates = (results: ReleaseGateResult[]): ReleaseGateResult[] =>
  results.filter((result) => result.mode === 'required' && result.state !== 'approved');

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
    const overridden = mode === 'required' && state !== 'approved';
    return { gate, mode, state, overridden, reason: overridden ? reason : null };
  });

/**
 * What the gates are asked about: the one commit a deploy ships (every Server deploys the same SHA, deploy Phase 2
 * plan Q4), else its branch. Null for a rollback, which returns to a release that was live before.
 */
export function gateRequest(
  run: Pick<DeployRun, 'projectId' | 'environmentKey' | 'kind' | 'sha' | 'ref'>,
): ReleaseGateRequest | null {
  if (run.kind !== 'deploy') return null;
  const ref = run.sha !== null ? { sha: run.sha } : run.ref !== null ? { branch: run.ref } : null;
  return ref === null ? null : { projectId: run.projectId, environmentKey: run.environmentKey, ref };
}
