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
  repoSlug,
  suiteError,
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
import { shortSha } from './markdown';
import { projectRepositoryText } from './repository';
import { checkRunSignOff, decisions, newest, producer, statusSignOff } from './sign-offs';
import { cut } from './text';

// Review design §3.10 and the Phase 2 plan §3.7 (REVIEW-15): whether the exact commit being deployed was signed off.
// For a deployed commit D: the pull request P that produced it, P's final head H, this App's newest record on H (a
// check run; a commit status with a token) and its recorded base, and an APPROVED review on H by someone other than
// P's author. review.approvals.forCommit answers with it, and `review`'s release gate is built from that answer, so
// deploy's plan row and the approval view can't disagree (plan choice 15). Every read is a GET; nothing is written.
// It fails safe: GitHub that is unknown or can't be reached gives `unknown`, and only the full chain gives `approved`.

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

export function createApprovals(deps: ReviewDeps): Approvals {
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
      found: Pick<ApprovalStatus, 'pull' | 'record' | 'approvedBy'> = {
        pull: null,
        record: null,
        approvedBy: null,
      },
    ): ApprovalStatus => ({
      repository,
      sha: d,
      state,
      reason,
      mode,
      summary: oneLine(`${check}: ${summary}`),
      ...found,
      // Review Phase 3 plan §3.4: the range arrives with its own PR.
      range: null,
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

    try {
      // The App reaches the repository (else notInstalled), then: D, P, H, its record, its approver.
      await api.repository(account.id, repository!, signal);
      d ??= (await api.branch(account.id, repository!, query.branch!, signal)).sha;
      const p = producer(await api.commitPulls(account.id, repository!, d, signal), d);
      if (p === undefined) return answer('none', null, `no pull request contains ${shortSha(d)}`);
      const h = p.headSha;
      const mergeSha = p.merged ? p.mergeSha : null;
      const pull: ApprovalStatus['pull'] = {
        number: p.number,
        title: p.title,
        url: p.url,
        state: p.merged ? 'merged' : p.state,
        headSha: h,
        baseRef: p.baseRef,
        mergeSha,
      };
      if (d !== h && d !== mergeSha)
        return answer(
          'stale',
          'intermediateCommit',
          `${shortSha(d)} is inside #${p.number} but isn't what was signed off`,
          {
            pull,
            record: null,
            approvedBy: null,
          },
        );

      // The App's own check runs where the host names their App (Phase 3 plan §3.3.4); else any status of the name.
      const token = !(account.auth === 'app' && api.capabilities.appIdentity);
      const found = token
        ? statusSignOff(await api.statuses(account.id, repository!, h, signal), h, check)
        : checkRunSignOff(
            await api.checkRuns(account.id, repository!, h, check, signal),
            h,
            check,
            deps.accounts.appClientId(account.id),
          );
      if (found === 'noAppIdentity') return unknownBecause('noAppIdentity');
      const reviews = await api.reviews(account.id, repository!, p.number, signal);
      // More reviews than the client reads: a later one might withdraw an approval, so nothing is concluded.
      if (reviews.truncated)
        return answer('unknown', 'unreachable', `#${p.number} has more reviews than can be read`, {
          pull,
          record: found,
          approvedBy: null,
        });
      const reviewers = decisions(reviews.items, p.author.login);
      const approval = newest(
        reviewers.filter((r) => r.state === 'APPROVED' && r.commitId === h),
        (r) => r.submittedAt,
      );
      const older = reviewers.find((r) => r.state === 'APPROVED' && r.commitId !== h);
      const approvedBy = approval
        ? { login: approval.login, at: approval.submittedAt, url: approval.url }
        : null;
      const details = { pull, record: found, approvedBy };
      const tag = `#${p.number}, base ${p.baseRef}`;

      if (found?.conclusion === 'failure')
        return answer('changesRequested', null, `changes requested on ${shortSha(h)} (${tag})`, details);
      if (found?.conclusion === 'success') {
        // A status may have had no room for its base, so token mode passes without one, and says so (#295).
        if (found.base === null && !token)
          return answer(
            'stale',
            'baseChanged',
            `the sign-off on ${shortSha(h)} doesn't record its base: test #${p.number} again`,
            details,
          );
        if (found.base !== null && found.base !== p.baseRef)
          return answer(
            'stale',
            'baseChanged',
            `signed off for ${found.base}, but #${p.number} now targets ${p.baseRef}`,
            details,
          );
        // Signed off against another branch than the one the environment deploys (security review of #303).
        if (target !== null && p.baseRef !== target.branch)
          return answer(
            'stale',
            'baseChanged',
            `#${p.number} targets ${p.baseRef}, but ${environmentKey} deploys ${target.branch}`,
            details,
          );
        if (approvedBy === null)
          return answer(
            'pending',
            'noApproval',
            `#${p.number} has no approving review on ${shortSha(h)}`,
            details,
          );
        const base = found.base === null ? `#${p.number}, base not recorded` : tag;
        const statusNote = token ? '; from a commit status, which any collaborator can set' : '';
        return answer(
          'approved',
          null,
          `approved by @${approvedBy.login} on ${shortSha(h)} (${base}), ${ago(approvedBy.at, deps.now())}${statusNote}`,
          details,
        );
      }
      if (older !== undefined)
        return answer(
          'stale',
          'headMoved',
          `#${p.number} has new commits since @${older.login}'s approval`,
          details,
        );
      return answer('pending', null, `#${p.number} hasn't been signed off on ${shortSha(h)}`, details);
    } catch (error) {
      const reason = unavailable(error);
      if (reason === null) throw error;
      return unknownBecause(reason);
    }
  }

  return {
    forCommit: lookup,

    async gate(req, mode, signal) {
      const status = await lookup(
        { projectId: req.projectId, environmentKey: req.environmentKey, ...req.ref },
        signal,
      );
      const record = projectRecord(deps.store, req.projectId);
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
            payload: status.sha === null ? req.ref : { sha: status.sha },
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
        },
      };
    },
  };
}
