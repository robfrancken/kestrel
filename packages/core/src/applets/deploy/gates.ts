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
// Review Phase 3 plan §3.4 (PR 6, Q18): deploy also tells the gates the commit live on the environment, from the
// Servers' history, so `review` checks every pull request merged since; or null when it can't say.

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

/**
 * Why a range can't be traced back to the live commit, besides a long range or a rewritten history (review of #356):
 * a hotfix deployed from another branch isn't on this branch's first parents.
 */
const RANGE_HINT =
  ' (if what is live is a hotfix deployed from another branch, it isn’t on this branch’s history, so the pull requests since can’t be traced)';

/** What the approval adds to its summary, one line per result. */
export const gateLines = (results: ReleaseGateResult[]): string[] =>
  results.map((result) => {
    const hint = result.data['reason'] === 'rangeTooLarge' ? RANGE_HINT : '';
    return result.mode === 'advisory'
      ? `Release gate (advisory): ${result.summary}${hint}`
      : result.state === 'approved'
        ? `Release gate: ${result.summary}`
        : `Release gate not met (required): ${result.summary}${hint}`;
  });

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
 * The commit live on the environment (review Phase 3 plan §3.4, Q18): each Server's newest succeeded deploy or
 * rollback, by when it finished, when it names a full SHA and every Server's is the same. Null otherwise: no Server, a
 * first deploy, a history without it, or Servers that disagree, which a required gate answers as unknown. Sent only as
 * a full lowercase SHA (review of #356).
 */
export function liveCommit(histories: readonly (readonly DeployHistoryEntry[])[]): string | null {
  const shas = histories.map((history) => {
    const newest = history
      .filter((entry) => entry.outcome === 'succeeded')
      .reduce<DeployHistoryEntry | null>(
        (best, entry) => (best === null || entry.finishedAt > best.finishedAt ? entry : best),
        null,
      );
    const sha = newest?.sha?.toLowerCase() ?? null;
    return sha !== null && FULL_SHA.test(sha) ? sha : null;
  });
  const [first] = shas;
  return first !== undefined && first !== null && shas.every((sha) => sha === first) ? first : null;
}

/**
 * What the gates are asked about: the one commit the run ships (every Server deploys the same SHA, deploy Phase 2
 * plan Q4). A releases deploy, or a rollback, is asked about its SHA only, and without one is `noCommit`. The script
 * strategy deploys its ref in place: a SHA is asked as one, any other ref as the branch it names (the request has no
 * kind for a tag: a tag can't resolve as a branch, so it reads unknown, never approved). A rollback to a release that
 * was live before (`liveBefore`) is exempt, null; one to a release that was never live is gated like a deploy (the
 * coordinator's decision, review of #309). A deploy also says what is live (`since`, liveCommit's): the gates then
 * check every pull request merged since; a rollback keeps today's rule, and says nothing of it.
 */
export function gateRequest(
  run: Pick<DeployRun, 'projectId' | 'environmentKey' | 'kind' | 'strategy' | 'sha' | 'ref'>,
  liveBefore: boolean,
  since?: string | null,
): ReleaseGateRequest | 'noCommit' | null {
  if (run.kind === 'rollback' && liveBefore) return null;
  const live =
    run.kind === 'rollback' || since === undefined ? {} : { since: since === null ? null : { sha: since } };
  const ask = (ref: ReleaseGateRequest['ref']): ReleaseGateRequest => ({
    projectId: run.projectId,
    environmentKey: run.environmentKey,
    ref,
    ...live,
  });
  if (run.sha !== null) return ask({ sha: run.sha });
  if (run.strategy === 'releases' || run.kind === 'rollback' || run.ref === null) return 'noCommit';
  return ask(FULL_SHA.test(run.ref) ? { sha: run.ref } : { branch: run.ref });
}
