import {
  DEFAULT_CHECK_NAME,
  isSuiteError,
  RANGE_COMMITS_MAX,
  suiteError,
  type ApprovalRange,
  type ApprovalReason,
  type ApprovalStatus,
  type GateMode,
  type ReleaseGateState,
  type RepoRef,
} from '@suite/contracts';

import { accountForHost } from '#mock-core/runtime/accounts';
import { projectRecord, projectView } from '#mock-core/runtime/projects';
import type { MockState } from '#mock-core/runtime/state';
import { sha as fixtureSha, type MockPull } from '#mock-core/fixtures/review';
import { madeAt, projectRepository, projectReviewSection, pullUrl, repo, shortSha } from './github';

// Whether a commit was signed off, in the mock (review Phase 2 plan §3.7): the fixtures' merged and open pull
// requests, and the records and reviews GitHub keeps (seeded, plus every sign-off the mock posts). In acme/shop:
// e1e2e3f merges #120, approved; #131's head has new commits since ana's approval (stale); #128's head has only
// another App's QA check (pending); 7e7e7e0 is inside #120 (stale); d0d1d2d was pushed directly (none).
// Review Phase 3 plan §3.4 and §6.7: asked `since` c0c0c0c (the commit live on the environment), e1e2e3f's range is
// #120 alone (approved), d0d1d2d's adds a direct push (pending, unreviewedCommits), and f0f1f2f's adds #128 (pending).
// Any other range reads as too large to walk.

type Single = Omit<ApprovalStatus, 'range'>;

/** The canned ranges: `<since>...<deployed>` → the pull requests merged in between, and the direct pushes. */
const RANGES: Record<string, { pulls: number[]; unreviewed: number }> = {
  [`${fixtureSha('c0c0c0c')}...${fixtureSha('e1e2e3f')}`]: { pulls: [120], unreviewed: 0 },
  [`${fixtureSha('c0c0c0c')}...${fixtureSha('d0d1d2d')}`]: { pulls: [120], unreviewed: 1 },
  [`${fixtureSha('c0c0c0c')}...${fixtureSha('f0f1f2f')}`]: { pulls: [120, 128], unreviewed: 0 },
};

/** The most severe state first: the range's answer is the worst of its pull requests'. */
const SEVERITY: readonly ReleaseGateState[] = [
  'unknown',
  'changesRequested',
  'stale',
  'pending',
  'none',
  'approved',
];

export interface ApprovalQuery {
  projectId?: string;
  repository?: RepoRef;
  environmentKey?: string;
  sha?: string;
  branch?: string;
  /** null: what is live isn't known (a first deploy). */
  since?: string | null;
}

/** The gate's mode for a Project environment: its file's `review.gates`, else advisory for production, else off. */
function modeFor(mock: MockState, projectId: string, environmentKey: string): GateMode {
  const set = projectReviewSection(mock, projectId)?.gates?.[environmentKey];
  if (set !== undefined) return set;
  const environment = projectView(mock, projectRecord(mock, projectId)).environments.find(
    (e) => e.key === environmentKey,
  );
  return environment?.tag === 'production' ? 'advisory' : 'off';
}

function unknown(
  repository: RepoRef | null,
  sha: string | null,
  mode: GateMode | null,
  reason: ApprovalReason,
  check: string,
): Single {
  const why: Record<string, string> = {
    notSignedIn: `not signed in to ${repository?.host ?? 'the code host'}`,
    notInstalled: 'the GitHub App is not installed',
    rateLimited: "GitHub's rate limit is used up",
    noRepository: 'no repository for this Project',
  };
  return {
    repository,
    sha,
    state: 'unknown',
    reason,
    mode,
    summary: `${check}: ${why[reason] ?? 'GitHub could not be reached'}`,
    pull: null,
    record: null,
    approvedBy: null,
  };
}

/** The answer for the deployed commit and, with `since`, every pull request merged after it (Phase 3 plan §3.4). */
export function approvalFor(mock: MockState, query: ApprovalQuery): ApprovalStatus {
  const single = singleApproval(mock, query);
  // What is live isn't known: a required gate (or a view with no mode) can't vouch for the range.
  if (query.since === null) {
    const check = single.summary.slice(0, single.summary.indexOf(':'));
    return single.mode === 'advisory'
      ? {
          ...single,
          summary: `${single.summary} (the range since the last deploy wasn't checked)`,
          range: null,
        }
      : {
          ...single,
          state: 'unknown',
          reason: 'rangeUnknown',
          summary: `${check}: can't tell what is live, so the pull requests since the last deploy weren't checked`,
          range: null,
        };
  }
  if (
    query.since === undefined ||
    single.sha === null ||
    query.since === single.sha ||
    single.repository === null
  )
    return { ...single, range: null };
  const check = single.summary.slice(0, single.summary.indexOf(':'));
  const canned = RANGES[`${query.since}...${single.sha}`];
  if (canned === undefined)
    return {
      ...single,
      state: 'unknown',
      reason: 'rangeTooLarge',
      summary: `${check}: the last deploy's commit isn't within ${RANGE_COMMITS_MAX} commits of this one`,
      range: null,
    };
  const found = repo(mock, single.repository);
  const pulls: ApprovalRange['pulls'] = canned.pulls.map((number) => {
    const merged = found.merged?.find((m) => m.number === number);
    const p = merged ?? found.pulls.find((o) => o.number === number)!;
    const each = singleApproval(mock, { repository: single.repository!, sha: merged?.mergeSha ?? p.headSha });
    return {
      number,
      title: p.title,
      url: pullUrl(single.repository!, number),
      state: each.state,
      reason: each.reason,
    };
  });
  const states = [...pulls.map((p) => p.state), ...(canned.unreviewed > 0 ? (['pending'] as const) : [])];
  const state = SEVERITY.find((severity) => states.includes(severity)) ?? 'approved';
  const worst = pulls.find((p) => p.state === state);
  const reason = state === 'approved' ? null : (worst?.reason ?? 'unreviewedCommits');
  const approved = pulls.filter((p) => p.state === 'approved').length;
  const rest = [
    ...pulls.filter((p) => p.state !== 'approved').map((p) => `#${p.number} ${p.state}`),
    ...(canned.unreviewed > 0 ? [`${canned.unreviewed} commit without a pull request`] : []),
  ];
  return {
    ...single,
    state,
    reason,
    summary: `${check}: ${pulls.length} pull requests since ${shortSha(query.since)}: ${approved} approved${rest.length > 0 ? `, ${rest.join(', ')}` : ''}`,
    range: { since: query.since, pulls, unreviewed: canned.unreviewed, truncated: false },
  };
}

function singleApproval(mock: MockState, query: ApprovalQuery): Single {
  const mode =
    query.projectId !== undefined && query.environmentKey !== undefined
      ? modeFor(mock, query.projectId, query.environmentKey)
      : null;
  const check =
    (query.projectId === undefined ? undefined : projectReviewSection(mock, query.projectId)?.check) ??
    DEFAULT_CHECK_NAME;
  let repository: RepoRef;
  try {
    repository = query.repository ?? projectRepository(mock, query.projectId!);
  } catch {
    return unknown(null, query.sha ?? null, mode, 'noRepository', check);
  }
  const account = accountForHost(mock, repository.host);
  if (account === null) return unknown(repository, query.sha ?? null, mode, 'notSignedIn', check);
  let found: ReturnType<typeof repo>;
  try {
    found = repo(mock, repository);
  } catch (error) {
    const code = isSuiteError(error) ? error.code : null;
    if (code === 'NOT_FOUND') throw error;
    const reason =
      code === 'RATE_LIMITED' ? 'rateLimited' : code === 'REMOTE_FORBIDDEN' ? 'notInstalled' : 'unreachable';
    return unknown(repository, query.sha ?? null, mode, reason, check);
  }

  const d =
    query.sha ??
    found.pulls.find((p) => p.headRef === query.branch)?.headSha ??
    found.branchHeads?.[query.branch!];
  if (d === undefined) throw suiteError('NOT_FOUND', `No branch ${query.branch} in ${repository.name}`);

  const merged = found.merged ?? [];
  const byNumber = (n: number): MockPull | undefined =>
    found.pulls.find((p) => p.number === n) ?? merged.find((p) => p.number === n);
  const p: MockPull | undefined =
    merged.find((m) => m.mergeSha === d) ??
    found.pulls.find((o) => o.headSha === d) ??
    merged.find((m) => m.headSha === d) ??
    (found.commits?.[d] === undefined ? undefined : byNumber(found.commits[d]));
  const base = { repository, sha: d, mode, approvedBy: null, record: null } as const;
  if (p === undefined)
    return {
      ...base,
      state: 'none',
      reason: null,
      summary: `${check}: no pull request contains ${shortSha(d)}`,
      pull: null,
    };

  const mergeSha = merged.find((m) => m.number === p.number)?.mergeSha ?? null;
  const pull = {
    number: p.number,
    title: p.title,
    url: pullUrl(repository, p.number),
    state: mergeSha === null ? ('open' as const) : ('merged' as const),
    headSha: p.headSha,
    baseRef: p.baseRef,
    mergeSha,
  };
  const head = p.headSha;
  const kind = account.auth === 'token' ? 'status' : 'checkRun';
  const newest = <T extends { ageMinutes: number }>(items: T[]): T | undefined =>
    items.reduce<T | undefined>(
      (best, item) => (best === undefined || item.ageMinutes <= best.ageMinutes ? item : best),
      undefined,
    );
  const latest = newest(
    (found.records ?? []).filter((r) => r.sha === head && r.name === check && r.kind === kind && r.thisApp),
  );
  const record =
    latest === undefined
      ? null
      : {
          kind: latest.kind,
          name: latest.name,
          conclusion: latest.conclusion,
          sha: latest.sha,
          base: latest.base,
          url: null,
          at: madeAt(mock, latest),
        };
  const reviews = (found.reviews ?? []).filter((r) => r.number === p.number && r.login !== p.author.login);
  const newestPerLogin = [...new Set(reviews.map((r) => r.login))].map((login) =>
    newest(reviews.filter((r) => r.login === login))!,
  );
  const approval = newestPerLogin.find((r) => r.state === 'APPROVED' && r.sha === head);
  const olderApproval = newestPerLogin.some((r) => r.state === 'APPROVED' && r.sha !== head);
  const approvedBy = approval ? { login: approval.login, at: madeAt(mock, approval), url: null } : null;

  const answer = (state: ReleaseGateState, reason: ApprovalReason | null, summary: string): Single => ({
    ...base,
    state,
    reason,
    summary: `${check}: ${summary}`,
    pull,
    record,
    approvedBy,
  });
  const tag = `#${p.number}, base ${p.baseRef}`;
  if (d !== head && d !== mergeSha)
    return answer(
      'stale',
      'intermediateCommit',
      `${shortSha(d)} is inside #${p.number} but isn't what was signed off`,
    );
  if (record?.conclusion === 'failure')
    return answer('changesRequested', null, `changes requested on ${shortSha(head)} (${tag})`);
  if (record?.conclusion === 'success') {
    // A sign-off that records no base passes only in token mode, where a status may not have room for it (#295).
    if (record.base === null && kind === 'checkRun')
      return answer('stale', 'baseChanged', `the sign-off on ${shortSha(head)} doesn't record its base`);
    if (record.base !== null && record.base !== p.baseRef)
      return answer(
        'stale',
        'baseChanged',
        `signed off for ${record.base}, but #${p.number} now targets ${p.baseRef}`,
      );
    if (approvedBy === null)
      return answer('pending', 'noApproval', `#${p.number} has no approving review on ${shortSha(head)}`);
    return answer('approved', null, `approved by @${approvedBy.login} on ${shortSha(head)} (${tag})`);
  }
  if (olderApproval) return answer('stale', 'headMoved', `#${p.number} has new commits since its approval`);
  return answer('pending', null, `#${p.number} hasn't been signed off`);
}
