import { brand } from '@suite/brand';
import {
  parseDeepLink,
  RANGE_PULLS_MAX,
  ReleaseGateResultSchema,
  suiteError,
  type Account,
  type ApprovalStatus,
} from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { merged, project, removeProjects, review, run, status } from './approval-fixtures';
import { ana, harness, sha, shop, type FakeGitHub, type Harness } from './fakes';

// Review Phase 3 plan §3.4 (PR 5, REVIEW-23): the gate across a range. With `since` (the commit live on the
// environment), every first-parent commit after it up to D is read: the pull request it came from, or none (a direct
// push). The answer is `approved` only when every pull request is and no commit came from none; otherwise the most
// severe state. A walk that doesn't reach `since` within 500 commits, more than 30 pull requests, or a history that
// can't be read is `unknown`, and a required gate whose live commit isn't known answers `unknown` too (review focus 6).

afterEach(removeProjects);

/** Commits on the branch: never one of the fixtures' ids. */
const at = (n: number) => n.toString(16).padStart(40, '0');
/** A pull request's final head. */
const head = (number: number) => `${number.toString(16).padStart(39, '0')}e`;
const SINCE = at(1);
const SHORT_SINCE = SINCE.slice(0, 7);

/**
 * The branch since SINCE, oldest first: each commit is the merge or squash commit of the pull request numbered, a
 * rebase merge when one number repeats, or a direct push (null). Returns D, the newest.
 */
function branch(fake: FakeGitHub, commits: (number | null)[]): string {
  const ids = commits.map((_, index) => at(index + 2));
  const newest = new Map<number, string>();
  commits.forEach((number, index) => number !== null && newest.set(number, ids[index]!));
  commits.forEach((number, index) => {
    if (number === null) return;
    const c = ids[index]!;
    fake.commitPullsOf.set(c, [
      merged({
        number,
        title: `Pull request ${number}`,
        url: `https://github.com/acme/shop/pull/${number}`,
        headSha: head(number),
        mergeSha: newest.get(number)!,
      }),
    ]);
  });
  const all = [SINCE, ...ids];
  fake.history = all
    .map((id, index) => ({ sha: id, parents: index === 0 ? [] : [all[index - 1]!] }))
    .reverse();
  return ids.at(-1)!;
}

type Outcome = 'approved' | 'unsigned' | 'changesRequested' | 'unapproved';

/** The pull request's sign-off on its head: this App's check run, and ana's approving review. */
function signOff(fake: FakeGitHub, number: number, outcome: Outcome = 'approved'): void {
  const sha = head(number);
  fake.checkRunsOf.set(
    sha,
    outcome === 'unsigned'
      ? []
      : [run({ headSha: sha, conclusion: outcome === 'changesRequested' ? 'failure' : 'success' })],
  );
  fake.reviewsOf.set(number, outcome === 'approved' ? [review({ commitId: sha })] : []);
}

const forCommit = (h: Harness, d: string, since?: string | null): Promise<ApprovalStatus> =>
  h.service.approvals.forCommit(
    { repository: shop, sha: d, ...(since === undefined ? {} : { since }) },
    h.signal,
  );

describe('the gate across a range', () => {
  it('answers for D alone when since is absent, or is D itself (a redeploy)', async () => {
    const h = harness();
    const d = branch(h.github, [128]);
    signOff(h.github, 128);
    for (const since of [undefined, d])
      expect(await forCommit(h, d, since)).toMatchObject({ state: 'approved', range: null });
    expect(h.github.calls).not.toContain('commits');
  });

  it('answers unknown for a required gate that can’t tell what is live, and says so where it is advisory (Q17)', async () => {
    const h = harness();
    const d = branch(h.github, [128]);
    signOff(h.github, 128);
    const required = project(h, { check: 'QA', gates: { production: 'required' } });
    const advisory = project(h, { check: 'QA', gates: { production: 'advisory' } });
    const ask = (projectId: string) =>
      h.service.approvals.forCommit(
        { projectId, environmentKey: 'production', sha: d, since: null },
        h.signal,
      );

    expect(await ask(required)).toMatchObject({
      state: 'unknown',
      reason: 'rangeUnknown',
      summary:
        "QA: can't tell what is live on production, so the pull requests since the last deploy weren't checked",
    });
    const shown = await ask(advisory);
    expect(shown).toMatchObject({ state: 'approved', reason: null });
    expect(shown.summary).toMatch(/; the pull requests since the last deploy weren't checked$/);
  });

  it('approves a clean range: each pull request merged since signed off and approved on its head', async () => {
    const h = harness();
    const d = branch(h.github, [128, 131]);
    signOff(h.github, 128);
    signOff(h.github, 131);

    expect(await forCommit(h, d, SINCE)).toMatchObject({
      state: 'approved',
      reason: null,
      summary: `QA: 2 pull requests since ${SHORT_SINCE}: all approved`,
      pull: { number: 131 },
      range: {
        since: SINCE,
        pulls: [
          {
            number: 131,
            title: 'Pull request 131',
            url: 'https://github.com/acme/shop/pull/131',
            state: 'approved',
            reason: null,
          },
          {
            number: 128,
            title: 'Pull request 128',
            url: 'https://github.com/acme/shop/pull/128',
            state: 'approved',
            reason: null,
          },
        ],
        unreviewed: 0,
        truncated: false,
      },
    });
  });

  it('counts a rebase merge’s commits as one pull request', async () => {
    const h = harness();
    const d = branch(h.github, [128, 131, 131, 131]);
    signOff(h.github, 128);
    signOff(h.github, 131);
    const status = await forCommit(h, d, SINCE);
    expect(status.state).toBe('approved');
    expect(status.range?.pulls.map((p) => p.number)).toEqual([131, 128]);
  });

  it('never approves a direct push: a commit from no pull request is pending, unreviewedCommits', async () => {
    const h = harness();
    const d = branch(h.github, [128, null]);
    signOff(h.github, 128);
    const status = await forCommit(h, d, SINCE);
    expect(status).toMatchObject({ state: 'pending', reason: 'unreviewedCommits', range: { unreviewed: 1 } });
    expect(status.summary).toBe(
      `QA: 1 pull request since ${SHORT_SINCE}: 1 approved, 1 commit from no pull request`,
    );
  });

  it('names each pull request that isn’t approved, and answers the most severe state', async () => {
    const h = harness();
    const d = branch(h.github, [128, 131, 134, 140]);
    signOff(h.github, 128);
    signOff(h.github, 131, 'unsigned');
    signOff(h.github, 134, 'changesRequested');
    signOff(h.github, 140, 'unapproved');

    const status = await forCommit(h, d, SINCE);

    expect(status.state).toBe('changesRequested');
    expect(status.summary).toBe(
      `QA: 4 pull requests since ${SHORT_SINCE}: 1 approved, #140 pending (no approving review), #134 changes requested, #131 pending`,
    );
    expect(status.range?.pulls.map((p) => [p.number, p.state, p.reason])).toEqual([
      [140, 'pending', 'noApproval'],
      [134, 'changesRequested', null],
      [131, 'pending', null],
      [128, 'approved', null],
    ]);
  });

  it('answers unknown when one pull request can’t be concluded', async () => {
    const h = harness();
    const d = branch(h.github, [128, 134]);
    signOff(h.github, 128);
    signOff(h.github, 134, 'changesRequested');
    h.github.reviewsTruncated = true;
    expect(await forCommit(h, d, SINCE)).toMatchObject({ state: 'unknown', reason: 'unreachable' });
  });

  it('answers unknown (rangeTooLarge) past 30 pull requests, without reading their sign-offs', async () => {
    const h = harness();
    const numbers = Array.from({ length: RANGE_PULLS_MAX + 20 }, (_, i) => 200 + i);
    const d = branch(h.github, numbers);
    for (const number of numbers) signOff(h.github, number);

    expect(await forCommit(h, d, SINCE)).toMatchObject({
      state: 'unknown',
      reason: 'rangeTooLarge',
      range: { since: SINCE, pulls: [], truncated: true },
    });
    expect(h.github.calls).not.toContain('checkRuns');
    // It stops mapping commits once the 31st pull request is found.
    expect(h.github.calls.filter((call) => call === 'commitPulls').length).toBeLessThan(RANGE_PULLS_MAX + 20);
  });

  it('answers unknown (rangeTooLarge) when the live commit is more than 500 commits back, or isn’t on the branch', async () => {
    const h = harness();
    const d = branch(
      h.github,
      Array.from({ length: 501 }, () => null),
    );
    expect(await forCommit(h, d, SINCE)).toMatchObject({ state: 'unknown', reason: 'rangeTooLarge' });
    expect(h.github.calls).not.toContain('commitPulls');

    const near = branch(h.github, [128]);
    signOff(h.github, 128);
    expect(await forCommit(h, near, sha('9'))).toMatchObject({
      state: 'unknown',
      reason: 'rangeTooLarge',
      summary: "QA: the last deploy's commit isn't within 500 commits of this one",
    });
  });

  it('answers unknown when the history can’t be read', async () => {
    const h = harness();
    const d = branch(h.github, [128]);
    h.github.failNext('commits', suiteError('IO_ERROR', 'github.com sent a page that doesn’t parse'));
    expect(await forCommit(h, d, SINCE)).toMatchObject({ state: 'unknown', reason: 'unreachable' });
  });

  it('sees a sign-off withdrawn since the last call at once: only the commits’ pull requests are kept (#309)', async () => {
    const h = harness();
    const d = branch(h.github, [128, 131]);
    signOff(h.github, 128);
    signOff(h.github, 131);
    const reads = (name: string) => h.github.calls.filter((call) => call === name).length;
    expect((await forCommit(h, d, SINCE)).state).toBe('approved');

    // A failure run on #128's head, within a minute: deploy's check after its prompt must see it.
    signOff(h.github, 128, 'changesRequested');
    h.clock.now = new Date(h.clock.now.getTime() + 60_000);
    expect((await forCommit(h, d, SINCE)).state).toBe('changesRequested');
    expect(reads('checkRuns')).toBe(4);
    expect(reads('reviews')).toBe(4);
    // Which pull request each commit came from never changes, so it isn't read again.
    expect(reads('commitPulls')).toBe(2);
  });

  it('stops every read of the range once one fails', async () => {
    const h = harness();
    const numbers = Array.from({ length: 25 }, (_, i) => 300 + i);
    const d = branch(h.github, [...numbers, ...Array.from({ length: 75 }, () => null)]);
    h.github.failNext('commitPulls', suiteError('RATE_LIMITED', 'github.com’s rate limit is used up'));

    expect(await forCommit(h, d, SINCE)).toMatchObject({ state: 'unknown', reason: 'rateLimited' });
    const read = h.github.calls.filter((call) => call === 'commitPulls').length;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(h.github.calls.filter((call) => call === 'commitPulls')).toHaveLength(read);
    expect(read).toBeLessThan(20);
  });

  it('answers rateLimited before reading the range when the requests left can’t cover it and the reserve', async () => {
    const h = harness();
    const d = branch(h.github, [128, 131]);
    h.github.rateLimits.set(ana.id, { remaining: 560, resetAt: '2026-10-21T11:00:00.000Z' });

    expect(await forCommit(h, d, SINCE)).toMatchObject({ state: 'unknown', reason: 'rateLimited' });
    expect(h.github.calls).not.toContain('commitPulls');
  });

  it('gives the release gate one line, data of at most 4 KiB with the range, and a link carrying since', async () => {
    const h = harness();
    const projectId = project(h, { check: 'QA', gates: { production: 'required' } });
    const numbers = Array.from({ length: RANGE_PULLS_MAX }, (_, i) => 100_000 + i);
    const d = branch(h.github, numbers);
    for (const number of numbers) signOff(h.github, number, 'unapproved');

    const result = await h.service.approvals.gate(
      { projectId, environmentKey: 'production', ref: { sha: d }, since: { sha: SINCE } },
      'required',
      h.signal,
    );

    expect(ReleaseGateResultSchema.safeParse(result).success).toBe(true);
    expect(result.state).toBe('pending');
    expect(result.summary.length).toBeLessThanOrEqual(500);
    expect(result.data['range']).toMatchObject({ since: SINCE, unreviewed: 0, truncated: false });
    expect((result.data['range'] as { pulls: unknown[] }).pulls[0]).toEqual({
      number: 100_029,
      state: 'pending',
    });
    expect(parseDeepLink(result.link!, brand.executableName)).toMatchObject({
      payload: { sha: d, since: SINCE },
    });
  });

  it('reads the range on a GitLab host too, from commit statuses', async () => {
    const gil: Account = { ...ana, id: 'acc-gil', kind: 'gitlab', host: 'gitlab.com', login: 'gil' };
    const h = harness([ana, gil]);
    const projectId = project(h, { check: 'QA' }, 'git@gitlab.com:acme/shop.git');
    const d = branch(h.gitlab, [128, null]);
    h.gitlab.statusesOf.set(head(128), [status()]);
    h.gitlab.reviewsOf.set(128, [review({ commitId: head(128) })]);

    const answered = await h.service.approvals.forCommit({ projectId, sha: d, since: SINCE }, h.signal);

    expect(answered).toMatchObject({
      state: 'pending',
      reason: 'unreviewedCommits',
      range: { unreviewed: 1 },
    });
    expect(answered.range?.pulls).toMatchObject([{ number: 128, state: 'approved' }]);
    expect(h.github.calls).toEqual([]);
  });
});
