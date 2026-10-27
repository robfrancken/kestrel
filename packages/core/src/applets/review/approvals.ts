import { brand } from '@suite/brand';
import {
  CheckNameSchema,
  DEFAULT_CHECK_NAME,
  DeployProjectSectionSchema,
  formatDeepLink,
  GateModeSchema,
  isDeployRepository,
  isSuiteError,
  parseRepoText,
  PULL_TITLE_MAX,
  RANGE_COMMITS_MAX,
  RANGE_PULLS_MAX,
  repoSlug,
  suiteError,
  type Account,
  type ApprovalQuerySchema,
  type ApprovalReason,
  type ApprovalStatus,
  type GateMode,
  type ReleaseGateMode,
  type ReleaseGateRequest,
  type ReleaseGateResult,
  type ReleaseGateState,
  type RepoRef,
} from '@suite/contracts';
import type { z } from 'zod';

import type { AppStore, ProjectRecord } from '#core/store/types';
import { accountFor, type ReviewDeps } from './deps';
import type { HostingApi, RawCommitPull } from './hosting/api';
import { shortSha } from './markdown';
import { firstParents, IN_FLIGHT, mapLimited, pullOf, rangeAnswer } from './range';
import { RESERVE } from './watch';
import { projectRepositoryText } from './repository';
import { checkRunSignOff, decisions, newest, producer, statusSignOff } from './sign-offs';
import { cut } from './text';

// Review design §3.10 and the Phase 2 plan §3.7 (REVIEW-15): whether the exact commit being deployed was signed off.
// For a deployed commit D: the pull request P that produced it, P's final head H, this App's newest record on H (a
// check run; a commit status with a token) and its recorded base, and an APPROVED review on H by someone other than
// P's author. review.approvals.forCommit answers with it, and `review`'s release gate is built from that answer, so
// deploy's plan row and the approval view can't disagree (plan choice 15). Every read is a GET; nothing is written.
// It fails safe: GitHub that is unknown or can't be reached gives `unknown`, and only the full chain gives `approved`.
// Review Phase 3 plan §3.4 (PR 5, REVIEW-23): with `since`, the commit live on the environment, every pull request
// merged after it goes through the same verdict (range.ts), and a required gate that doesn't know what is live answers
// `unknown`.

type ApprovalQuery = z.infer<typeof ApprovalQuerySchema>;

export interface Approvals {
  forCommit(query: ApprovalQuery, signal: AbortSignal): Promise<ApprovalStatus>;
  /** `review`'s release gate (the provider's check, `mode` from gateMode): forCommit for the deployed commit. */
  gate(req: ReleaseGateRequest, mode: ReleaseGateMode, signal: AbortSignal): Promise<ReleaseGateResult>;
}

/** The summary's limit, as ApprovalStatus and ReleaseGateResult have it. */
const SUMMARY_MAX = 500;

function projectRecord(store: AppStore, projectId: string): ProjectRecord {
  const record = store.projects.get(projectId);
  if (!record) throw suiteError('NOT_FOUND', `Project ${projectId} not found`);
  return record;
}

/** The project file's `review` section as it was last valid, read as loosely as repository.ts reads it. */
const reviewSection = (record: ProjectRecord): Record<string, unknown> | undefined =>
  record.data.lastGoodFile?.['review'] as Record<string, unknown> | undefined;

/**
 * The gate's mode for a Project environment (synchronous, from the last valid project file): its `review.gates`
 * entry, else `advisory` for an environment tagged production, else `off`. An entry that isn't a mode is ignored.
 * NOT_FOUND for an unknown Project.
 */
export function gateMode(store: AppStore, projectId: string, environmentKey: string): GateMode {
  const record = projectRecord(store, projectId);
  const gates = reviewSection(record)?.['gates'] as Record<string, unknown> | undefined;
  const set = GateModeSchema.safeParse(gates?.[environmentKey]);
  if (set.success) return set.data;
  const environment = record.data.environments.find((e) => e.key === environmentKey);
  return environment?.tag === 'production' ? 'advisory' : 'off';
}

/** The check the Project's sign-offs are posted under: its `review.check`, else QA. */
function checkName(record: ProjectRecord | null): string {
  const check = CheckNameSchema.safeParse(record === null ? undefined : reviewSection(record)?.['check']);
  return check.success ? check.data : DEFAULT_CHECK_NAME;
}

/**
 * What deploy ships to an environment, read from the project file's `deploy` section as deploy reads it: the recipe's
 * repository, else the detected git remote; the environment's branch, else the detected default branch, else main.
 * Null when the Project doesn't deploy there (security review of #303: the gate vouches only for what is shipped).
 */
function deployTarget(
  record: ProjectRecord,
  environmentKey: string,
): { repository: string | null; branch: string } | null {
  const section = DeployProjectSectionSchema.safeParse(record.data.lastGoodFile?.['deploy']);
  const environment = section.success ? section.data.environments[environmentKey] : undefined;
  if (!section.success || environment === undefined) return null;
  const { gitRemote, defaultBranch } = record.data.detected;
  return {
    repository:
      section.data.recipe.repository ??
      (gitRemote !== null && isDeployRepository(gitRemote) ? gitRemote : null),
    branch: environment.branch ?? defaultBranch ?? 'main',
  };
}

const sameRepository = (a: RepoRef, b: RepoRef): boolean =>
  a.host === b.host &&
  a.owner.toLowerCase() === b.owner.toLowerCase() &&
  a.name.toLowerCase() === b.name.toLowerCase();

/** "just now", "12 min ago", "2 h ago", "3 days ago". */
function ago(at: string, now: Date): string {
  const minutes = Math.max(Math.floor((now.getTime() - Date.parse(at)) / 60_000), 0);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${hours} h ago` : `${Math.floor(hours / 24)} days ago`;
}

/** One line of at most SUMMARY_MAX: a login or ref GitHub sent can't break it. */
const oneLine = (text: string): string => cut(text.replace(/\p{Cc}/gu, ' '), SUMMARY_MAX);

/**
 * Why GitHub can't answer now, for the errors that mean it: never signed in or expired, rate-limited, the App not
 * installed, or not reached. Anything else (NOT_FOUND, INVALID_INPUT, a cancel) is the caller's to see.
 */
function unavailable(error: unknown): ApprovalReason | null {
  if (!isSuiteError(error)) return null;
  switch (error.code) {
    case 'AUTH_FAILED':
      return 'notSignedIn';
    case 'RATE_LIMITED':
      return 'rateLimited';
    case 'REMOTE_FORBIDDEN': {
      const reason = (error.data as { reason?: unknown } | undefined)?.reason;
      return reason === 'appNotInstalled'
        ? 'notInstalled'
        : reason === 'ssoRequired'
          ? 'notSignedIn'
          : 'unreachable';
    }
    case 'CONNECTION_REFUSED':
    case 'CONNECTION_TIMEOUT':
    case 'TIMEOUT':
    case 'EGRESS_DENIED':
    case 'IO_ERROR':
      return 'unreachable';
    default:
      return null;
  }
}

const UNKNOWN_TEXT: Partial<Record<ApprovalReason, (repository: RepoRef | null) => string>> = {
  notSignedIn: (r) => `not signed in to ${r?.host ?? 'the code host'}`,
  rateLimited: (r) => `the rate limit of ${r?.host ?? 'the code host'} is used up`,
  notInstalled: (r) => `the GitHub App isn't installed on ${r === null ? 'the repository' : repoSlug(r)}`,
  noAppIdentity: () => "this App's check runs can't be told from others'",
  noRepository: () => 'no repository for this Project',
};

/** A pull request as an approval describes it. */
const describePull = (p: RawCommitPull): NonNullable<ApprovalStatus['pull']> => ({
  number: p.number,
  title: p.title,
  url: p.url,
  state: p.merged ? 'merged' : p.state,
  headSha: p.headSha,
  baseRef: p.baseRef,
  mergeSha: p.merged ? p.mergeSha : null,
});

/**
 * Which pull request a first-parent commit came from never changes, so it is kept, per repository and branch: a
 * repeated walk reads only the sign-offs again. Nothing that can change is kept (security review of #356: a sign-off
 * withdrawn while deploy's prompt was open must be seen, as #309 asks).
 */
const SOURCES_MAX = 5_000;

/** Merging a range's pull requests stops here: one more than RANGE_PULLS_MAX is enough to answer rangeTooLarge. */
class TooManyPulls extends Error {}

/** One pull request's answer (plan choice 9): the state, why, one line, and what it was read from. */
type Verdict = Pick<ApprovalStatus, 'state' | 'reason' | 'summary' | 'pull' | 'record' | 'approvedBy'>;

/** Where one lookup reads the sign-offs. */
interface Reading {
  account: Account;
  api: HostingApi;
  repository: RepoRef;
  check: string;
  /** What the environment deploys, when asked for one. */
  target: { repository: string | null; branch: string } | null;
  environmentKey: string | undefined;
  signal: AbortSignal;
}

export function createApprovals(deps: ReviewDeps): Approvals {
  const sources = new Map<string, RawCommitPull | null>();

  /**
   * Whether pull request `p` was signed off, as one function decides it for the single commit and for each pull
   * request of a range (plan choice 9): this App's newest record on its final head H and the base it recorded, the
   * branch the environment deploys, and an approving review on H by someone other than its author.
   */
  async function pullVerdict(r: Reading, p: RawCommitPull): Promise<Verdict> {
    const { account, api, repository, check, signal } = r;
    const h = p.headSha;
    const pull = describePull(p);
    const verdict = (
      state: ReleaseGateState,
      reason: ApprovalReason | null,
      summary: string,
      found: Pick<Verdict, 'record' | 'approvedBy'> = { record: null, approvedBy: null },
    ): Verdict => ({ state, reason, summary, pull, ...found });

    // The App's own check runs where the host names their App (Phase 3 plan §3.3.4); else any status of the name.
    const token = !(account.auth === 'app' && api.capabilities.appIdentity);
    const found = token
      ? statusSignOff(await api.statuses(account.id, repository, h, signal), h, check)
      : checkRunSignOff(
          await api.checkRuns(account.id, repository, h, check, signal),
          h,
          check,
          deps.accounts.appClientId(account.id),
        );
    if (found === 'noAppIdentity')
      return verdict('unknown', 'noAppIdentity', UNKNOWN_TEXT.noAppIdentity!(repository));
    const reviews = await api.reviews(account.id, repository, p.number, signal);
    // More reviews than the client reads: a later one might withdraw an approval, so nothing is concluded.
    if (reviews.truncated)
      return verdict('unknown', 'unreachable', `#${p.number} has more reviews than can be read`, {
        record: found,
        approvedBy: null,
      });
    const reviewers = decisions(reviews.items, p.author.login);
    const approval = newest(
      reviewers.filter((review) => review.state === 'APPROVED' && review.commitId === h),
      (review) => review.submittedAt,
    );
    const older = reviewers.find((review) => review.state === 'APPROVED' && review.commitId !== h);
    const approvedBy = approval
      ? { login: approval.login, at: approval.submittedAt, url: approval.url }
      : null;
    const details = { record: found, approvedBy };
    const tag = `#${p.number}, base ${p.baseRef}`;

    if (found?.conclusion === 'failure')
      return verdict('changesRequested', null, `changes requested on ${shortSha(h)} (${tag})`, details);
    if (found?.conclusion === 'success') {
      // A status may have had no room for its base, so token mode passes without one, and says so (#295).
      if (found.base === null && !token)
        return verdict(
          'stale',
          'baseChanged',
          `the sign-off on ${shortSha(h)} doesn't record its base: test #${p.number} again`,
          details,
        );
      if (found.base !== null && found.base !== p.baseRef)
        return verdict(
          'stale',
          'baseChanged',
          `signed off for ${found.base}, but #${p.number} now targets ${p.baseRef}`,
          details,
        );
      // Signed off against another branch than the one the environment deploys (security review of #303).
      if (r.target !== null && p.baseRef !== r.target.branch)
        return verdict(
          'stale',
          'baseChanged',
          `#${p.number} targets ${p.baseRef}, but ${r.environmentKey} deploys ${r.target.branch}`,
          details,
        );
      if (approvedBy === null)
        return verdict(
          'pending',
          'noApproval',
          `#${p.number} has no approving review on ${shortSha(h)}`,
          details,
        );
      const base = found.base === null ? `#${p.number}, base not recorded` : tag;
      const statusNote = token ? '; from a commit status, which any collaborator can set' : '';
      return verdict(
        'approved',
        null,
        `approved by @${approvedBy.login} on ${shortSha(h)} (${base}), ${ago(approvedBy.at, deps.now())}${statusNote}`,
        details,
      );
    }
    if (older !== undefined)
      return verdict(
        'stale',
        'headMoved',
        `#${p.number} has new commits since @${older.login}'s approval`,
        details,
      );
    return verdict('pending', null, `#${p.number} hasn't been signed off on ${shortSha(h)}`, details);
  }

  /** The merged pull request first-parent commit `c` came from (null: a direct push), read once per repository and branch. */
  async function sourceOf(r: Reading, c: string, signal: AbortSignal): Promise<RawCommitPull | null> {
    const { account, api, repository, target } = r;
    const key = JSON.stringify([
      account.id,
      repository.host,
      repository.owner.toLowerCase(),
      repository.name.toLowerCase(),
      target?.branch ?? null,
      c,
    ]);
    if (sources.has(key)) return sources.get(key)!;
    const found =
      pullOf(await api.commitPulls(account.id, repository, c, signal), c, target?.branch ?? null) ?? null;
    sources.set(key, found);
    const [oldest] = sources.keys();
    if (sources.size > SOURCES_MAX && oldest !== undefined) sources.delete(oldest);
    return found;
  }

  async function lookup(query: ApprovalQuery, signal: AbortSignal): Promise<ApprovalStatus> {
    const record = query.projectId === undefined ? null : projectRecord(deps.store, query.projectId);
    const mode =
      query.projectId !== undefined && query.environmentKey !== undefined
        ? gateMode(deps.store, query.projectId, query.environmentKey)
        : null;
    const check = checkName(record);
    let repository: RepoRef | null = query.repository ?? null;
    let d: string | null = query.sha ?? null;
    const answer = (
      state: ReleaseGateState,
      reason: ApprovalReason | null,
      summary: string,
      found: Partial<Pick<ApprovalStatus, 'pull' | 'record' | 'approvedBy' | 'range'>> = {},
    ): ApprovalStatus => ({
      repository,
      sha: d,
      state,
      reason,
      mode,
      summary: oneLine(`${check}: ${summary}`),
      pull: found.pull ?? null,
      record: found.record ?? null,
      approvedBy: found.approvedBy ?? null,
      range: found.range ?? null,
    });
    const unknownBecause = (reason: ApprovalReason) =>
      answer(
        'unknown',
        reason,
        UNKNOWN_TEXT[reason]?.(repository) ?? `${repository?.host ?? 'GitHub'} could not be reached`,
      );

    if (record !== null) {
      const text = await projectRepositoryText(deps, record.id);
      repository = text === null ? null : parseRepoText(text);
      if (repository === null) return unknownBecause('noRepository');
    }
    const environmentKey = query.environmentKey;
    const target =
      record === null || environmentKey === undefined ? null : deployTarget(record, environmentKey);
    if (target?.repository != null) {
      const shipped = parseRepoText(target.repository);
      if (shipped === null || !sameRepository(shipped, repository!))
        return answer(
          'unknown',
          'noRepository',
          `the sign-offs are read from ${repoSlug(repository!)}, but ${environmentKey} deploys from another repository`,
        );
    }
    const account = accountFor(deps.accounts, repository!.host);
    if (!account) return unknownBecause('notSignedIn');
    const api = deps.hosting(account.kind);
    const limit = api.rateLimit(account.id);
    if (limit !== null && limit.remaining === 0 && Date.parse(limit.resetAt) > deps.now().getTime())
      return unknownBecause('rateLimited');
    const reading: Reading = { account, api, repository: repository!, check, target, environmentKey, signal };

    /** Phase 2's answer: D's pull request P, which must have D as its head or its merge. */
    async function single(sha: string): Promise<ApprovalStatus> {
      const p = producer(await api.commitPulls(account!.id, repository!, sha, signal), sha);
      if (p === undefined) return answer('none', null, `no pull request contains ${shortSha(sha)}`);
      if (sha !== p.headSha && sha !== (p.merged ? p.mergeSha : null))
        return answer(
          'stale',
          'intermediateCommit',
          `${shortSha(sha)} is inside #${p.number} but isn't what was signed off`,
          { pull: describePull(p) },
        );
      // Read afresh each time, as in Phase 2: only a range's verdicts are kept.
      const verdict = await pullVerdict(reading, p);
      return answer(verdict.state, verdict.reason, verdict.summary, verdict);
    }

    /**
     * Plan §3.4: every pull request merged after `since` up to D, by D's first parents, each through the same verdict.
     * Not reaching `since` within RANGE_COMMITS_MAX commits, or more than RANGE_PULLS_MAX pull requests, is unknown.
     */
    async function ranged(sha: string, since: string): Promise<ApprovalStatus> {
      const tooLarge = (summary: string, unreviewed = 0) =>
        answer('unknown', 'rangeTooLarge', summary, {
          range: { since, pulls: [], unreviewed, truncated: true },
        });
      const { commits } = await api.commits(account!.id, repository!, sha, RANGE_COMMITS_MAX, signal);
      const chain = firstParents(commits, sha, since);
      if (chain === null)
        return tooLarge(`the last deploy's commit isn't within ${RANGE_COMMITS_MAX} commits of this one`);
      // What the range may cost: a read per commit not yet mapped, and two per pull request (its record, its
      // reviews). Refused up front when that would dig into the watcher's reserve (security review of #356).
      const left = api.rateLimit(account!.id);
      const cost = chain.length + 2 * RANGE_PULLS_MAX;
      if (left !== null && left.remaining < cost + RESERVE && Date.parse(left.resetAt) > deps.now().getTime())
        return unknownBecause('rateLimited');
      const found = new Set<number>();
      let mapped: (RawCommitPull | null)[];
      try {
        mapped = await mapLimited(
          chain,
          IN_FLIGHT,
          async (c, shared) => {
            const p = await sourceOf(reading, c, shared);
            if (p !== null) found.add(p.number);
            if (found.size > RANGE_PULLS_MAX) throw new TooManyPulls();
            return p;
          },
          signal,
        );
      } catch (error) {
        if (!(error instanceof TooManyPulls)) throw error;
        return tooLarge(`more than ${RANGE_PULLS_MAX} pull requests since ${shortSha(since)} to check`);
      }
      const pulls = new Map<number, RawCommitPull>();
      for (const p of mapped) if (p !== null && !pulls.has(p.number)) pulls.set(p.number, p);
      const unreviewed = mapped.filter((p) => p === null).length;
      const merged = [...pulls.values()];
      // Each pull request's record and reviews are read on every call, with ETags: a withdrawn sign-off shows at once.
      const each = await mapLimited(
        merged,
        IN_FLIGHT,
        (p, shared) => pullVerdict({ ...reading, signal: shared }, p),
        signal,
      );
      const lines = merged.map((p, index) => ({
        number: p.number,
        title: cut(p.title, PULL_TITLE_MAX),
        url: p.url,
        state: each[index]!.state,
        reason: each[index]!.reason,
      }));
      const { state, reason, summary, range } = rangeAnswer(since, lines, unreviewed);
      // D's own pull request, when it came from one, is the one the answer describes.
      const own = mapped[0] === null || mapped[0] === undefined ? undefined : each[merged.indexOf(mapped[0])];
      return answer(state, reason, summary, { ...own, range });
    }

    /** Q17: what is live isn't known, so a required gate can't vouch for the range; elsewhere D's answer says so. */
    const unranged = (status: ApprovalStatus): ApprovalStatus =>
      mode === 'required'
        ? answer(
            'unknown',
            'rangeUnknown',
            `can't tell what is live on ${environmentKey}, so the pull requests since the last deploy weren't checked`,
            status,
          )
        : {
            ...status,
            summary: oneLine(`${status.summary}; the pull requests since the last deploy weren't checked`),
          };

    try {
      // The App reaches the repository (else notInstalled), then: D, P, H, its record, its approver.
      await api.repository(account.id, repository!, signal);
      d ??= (await api.branch(account.id, repository!, query.branch!, signal)).sha;
      const { since } = query;
      if (since === undefined || since === d) return await single(d);
      if (since === null) return unranged(await single(d));
      return await ranged(d, since);
    } catch (error) {
      const reason = unavailable(error);
      if (reason === null) throw error;
      return unknownBecause(reason);
    }
  }

  return {
    forCommit: lookup,

    async gate(req, mode, signal) {
      // Plan §3.4: deploy's live commit, when it says, asks about the range; the link carries it to the view.
      const since = req.since === undefined ? {} : { since: req.since?.sha ?? null };
      const status = await lookup(
        { projectId: req.projectId, environmentKey: req.environmentKey, ...req.ref, ...since },
        signal,
      );
      const record = projectRecord(deps.store, req.projectId);
      const range = status.range;
      return {
        gate: 'review',
        mode,
        state: status.state,
        summary: status.summary,
        link: formatDeepLink(
          {
            commandId: 'review.approvalFor',
            project: record.data.lastGoodFile?.name ?? record.data.name,
            env: req.environmentKey,
            payload: { ...(status.sha === null ? req.ref : { sha: status.sha }), ...since },
          },
          brand.executableName,
        ),
        data: {
          repository: status.repository === null ? null : repoSlug(status.repository),
          sha: status.sha,
          pull: status.pull?.number ?? null,
          check: checkName(record),
          approvedBy: status.approvedBy?.login ?? null,
          reason: status.reason,
          // At most RANGE_PULLS_MAX numbers and states: well under the 4 KiB the registry takes.
          ...(range === null
            ? {}
            : {
                range: {
                  since: range.since,
                  pulls: range.pulls.map((p) => ({ number: p.number, state: p.state })),
                  unreviewed: range.unreviewed,
                  truncated: range.truncated,
                },
              }),
        },
      };
    },
  };
}
