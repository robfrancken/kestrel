import { brand } from '@suite/brand';
import {
  parseDeepLink,
  ReleaseGateResultSchema,
  suiteError,
  type ReleaseGateRequest,
} from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import type { CoreServices } from '#core/services';
import { gateMode } from '../approvals';
import reviewGate from '../release-gate';
import {
  D,
  github,
  H,
  marker,
  merged,
  OLDER,
  project,
  pull,
  removeProjects,
  review,
  run,
  status,
} from './approval-fixtures';
import { ana, harness, type Harness } from './fakes';

// Review Phase 2 plan §3.7 (REVIEW-15): `review`'s release gate, one test per row of the states table, against the
// in-memory GitHub. A deployed commit D, the pull request P that produced it, P's final head H, this App's record on H
// and an approving review on H. Unknown or unreachable GitHub never reads as approved.

afterEach(removeProjects);

const request = (projectId: string, ref: ReleaseGateRequest['ref'] = { sha: D }): ReleaseGateRequest => ({
  projectId,
  environmentKey: 'production',
  ref,
});

async function gate(h: Harness, projectId: string, ref: ReleaseGateRequest['ref'] = { sha: D }) {
  const result = await h.service.approvals.gate(request(projectId, ref), 'required', h.signal);
  // Every answer must pass the registry's own check, or it would read `unknown`.
  expect(ReleaseGateResultSchema.safeParse(result).success).toBe(true);
  return result;
}

const stateOf = async (h: Harness, projectId: string, ref?: ReleaseGateRequest['ref']) => {
  const { state, data } = await gate(h, projectId, ref);
  return [state, data['reason']];
};

describe('approved', () => {
  it('approves a squash or merge commit whose pull request was signed off and approved on its head', async () => {
    const h = harness();
    const projectId = project(h);
    github(h, { pulls: [merged({ mergeSha: D })], runs: [run()], reviews: [review()] });
    const result = await gate(h, projectId);
    expect(result).toMatchObject({
      gate: 'review',
      mode: 'required',
      state: 'approved',
      summary: 'QA: approved by @ana on eeeeeee (#128, base main), 2 h ago',
      data: { repository: 'acme/shop', sha: D, pull: 128, check: 'QA', approvedBy: 'ana', reason: null },
    });
    expect(parseDeepLink(result.link!, brand.executableName)).toMatchObject({
      commandId: 'review.approvalFor',
      project: 'shop',
      env: 'production',
      payload: { sha: D },
    });
    expect(new TextEncoder().encode(JSON.stringify(result.data)).length).toBeLessThan(1024);
  });

  it("approves a rebase merge's last commit, but calls an earlier rebased commit stale", async () => {
    const h = harness();
    const projectId = project(h);
    github(h, { pulls: [merged({ mergeSha: D })], runs: [run()], reviews: [review()] });
    expect(await stateOf(h, projectId)).toEqual(['approved', null]);
    // The commit before the last one GitHub rebased onto main belongs to #128 but is neither its head nor its merge.
    github(h, { pulls: [merged({ mergeSha: D })], runs: [run()], reviews: [review()] }, OLDER);
    expect(await stateOf(h, projectId, { sha: OLDER })).toEqual(['stale', 'intermediateCommit']);
  });

  it('approves the head itself, of a merged pull request or an open one', async () => {
    const h = harness();
    const projectId = project(h);
    github(h, { pulls: [merged()], runs: [run()], reviews: [review()] }, H);
    expect(await stateOf(h, projectId, { sha: H })).toEqual(['approved', null]);
    github(h, { pulls: [pull()], runs: [run()], reviews: [review()] }, H);
    expect(await stateOf(h, projectId, { sha: H })).toEqual(['approved', null]);
  });

  it('prefers the pull request a commit merges over one it is the head of', async () => {
    const h = harness();
    const projectId = project(h);
    github(h, {
      pulls: [pull({ number: 140, headSha: D }), merged({ mergeSha: D })],
      runs: [run()],
      reviews: [review()],
    });
    expect((await gate(h, projectId)).data).toMatchObject({ pull: 128 });
  });

  it("follows a reviewer's latest decision: a comment after an approval keeps it", async () => {
    const h = harness();
    const projectId = project(h);
    github(h, {
      pulls: [merged({ mergeSha: D })],
      runs: [run()],
      reviews: [review(), review({ state: 'COMMENTED', submittedAt: '2026-10-21T09:00:00Z' })],
    });
    expect(await stateOf(h, projectId)).toEqual(['approved', null]);
  });
});

describe('stale', () => {
  it('calls a sign-off for another base stale after a retarget (review focus 1)', async () => {
    const h = harness();
    const projectId = project(h);
    github(h, { pulls: [merged({ mergeSha: D })], runs: [run({}, 'release')], reviews: [review()] });
    const result = await gate(h, projectId);
    expect([result.state, result.data['reason']]).toEqual(['stale', 'baseChanged']);
    expect(result.summary).toBe('QA: signed off for release, but #128 now targets main');
  });

  it("doesn't approve an App sign-off that records no base (#295)", async () => {
    const h = harness();
    const projectId = project(h);
    github(h, { pulls: [merged({ mergeSha: D })], runs: [run({}, null)], reviews: [review()] });
    const result = await gate(h, projectId);
    expect([result.state, result.data['reason']]).toEqual(['stale', 'baseChanged']);
    expect(result.summary).toBe("QA: the sign-off on eeeeeee doesn't record its base: test #128 again");
  });

  it("reads no base from a marker for another head, or one that isn't a branch name", async () => {
    const h = harness();
    const projectId = project(h);
    for (const summary of [
      `Signed off.\n${marker('main', OLDER)}`,
      `Signed off.\n${marker('main..x', H)}`,
      `Signed off.\n${marker('main', H)}\nand then more text`,
    ]) {
      github(h, { pulls: [merged({ mergeSha: D })], runs: [run({ summary })], reviews: [review()] });
      expect(await stateOf(h, projectId)).toEqual(['stale', 'baseChanged']);
    }
    // A base with `<` and `>` escaped reads back as itself.
    github(h, {
      pulls: [merged({ mergeSha: D, baseRef: 'a->b' })],
      runs: [run({}, 'a->b')],
      reviews: [review()],
    });
    expect(await stateOf(h, projectId)).toEqual(['approved', null]);
  });

  it('calls an approval on an older commit stale when the head has no sign-off', async () => {
    const h = harness();
    const projectId = project(h);
    github(h, { pulls: [merged({ mergeSha: D })], runs: [], reviews: [review({ commitId: OLDER })] });
    const result = await gate(h, projectId);
    expect([result.state, result.data['reason']]).toEqual(['stale', 'headMoved']);
    expect(result.summary).toBe("QA: #128 has new commits since @ana's approval");
  });
});

describe('changes requested, pending and none', () => {
  it('says changes were requested when the newest of its records on the head failed (a withdrawal)', async () => {
    const h = harness();
    const projectId = project(h);
    github(h, {
      pulls: [merged({ mergeSha: D })],
      runs: [run(), run({ conclusion: 'failure', completedAt: '2026-10-21T09:30:00Z' })],
      reviews: [review()],
    });
    expect(await stateOf(h, projectId)).toEqual(['changesRequested', null]);
  });

  it('keeps a success without an approving review pending: dismissed, the author, or another commit', async () => {
    const h = harness();
    const projectId = project(h);
    for (const reviews of [
      [review({ state: 'DISMISSED' })],
      [review(), review({ state: 'CHANGES_REQUESTED', submittedAt: '2026-10-21T09:00:00Z' })],
      [review({ login: 'Bob' })],
      [],
    ]) {
      github(h, { pulls: [merged({ mergeSha: D })], runs: [run()], reviews });
      expect(await stateOf(h, projectId)).toEqual(['pending', 'noApproval']);
    }
  });

  it("counts only this App's check runs (review focus 5), so another App's QA leaves it pending", async () => {
    const h = harness();
    const projectId = project(h);
    github(h, {
      pulls: [merged({ mergeSha: D })],
      runs: [run({ appClientId: 'Iv1.other', appId: '9999' })],
      // A collaborator's commit status named QA counts for nothing with an App sign-in either.
      statuses: [status()],
      reviews: [review()],
    });
    const result = await gate(h, projectId);
    expect([result.state, result.data['reason']]).toEqual(['pending', null]);
    expect(result.summary).toBe("QA: #128 hasn't been signed off on eeeeeee");
  });

  it('says none for a commit no pull request contains', async () => {
    const h = harness();
    const projectId = project(h);
    github(h, { pulls: [] });
    const result = await gate(h, projectId);
    expect([result.state, result.data['reason']]).toEqual(['none', null]);
    expect(result.summary).toBe('QA: no pull request contains ddddddd');
    expect(h.github.calls).not.toContain('checkRuns');
  });
});

describe('token mode', () => {
  const token = { ...ana, id: 'acc-token', auth: 'token' as const };

  it('reads the newest commit status, says anyone could set it, and takes its base from the suffix', async () => {
    const h = harness([token]);
    const projectId = project(h);
    github(h, {
      pulls: [merged({ mergeSha: D })],
      runs: [run()],
      statuses: [status(), status({ state: 'failure', createdAt: '2026-10-21T07:00:00Z' })],
      reviews: [review()],
    });
    const result = await gate(h, projectId);
    expect(result.state).toBe('approved');
    expect(result.summary).toBe(
      'QA: approved by @ana on eeeeeee (#128, base main), 2 h ago; from a commit status, which any collaborator can set',
    );
    expect(h.github.calls).not.toContain('checkRuns');
  });

  it('approves a status without a base, saying so, but not one for another base', async () => {
    const h = harness([token]);
    const projectId = project(h);
    github(h, {
      pulls: [merged({ mergeSha: D })],
      statuses: [status({ description: '7 of 7 passed' })],
      reviews: [review()],
    });
    const result = await gate(h, projectId);
    expect(result.state).toBe('approved');
    expect(result.summary).toContain('(#128, base not recorded)');
    github(h, {
      pulls: [merged({ mergeSha: D })],
      statuses: [status({ description: '7 of 7 passed · base release' })],
      reviews: [review()],
    });
    expect(await stateOf(h, projectId)).toEqual(['stale', 'baseChanged']);
  });

  it('calls a failed status changes requested, and a pending one no sign-off', async () => {
    const h = harness([token]);
    const projectId = project(h);
    github(h, {
      pulls: [merged({ mergeSha: D })],
      statuses: [status({ state: 'error' })],
      reviews: [review()],
    });
    expect(await stateOf(h, projectId)).toEqual(['changesRequested', null]);
    github(h, { pulls: [merged({ mergeSha: D })], statuses: [status({ state: 'pending' })], reviews: [] });
    expect(await stateOf(h, projectId)).toEqual(['pending', null]);
  });
});

describe('unknown: GitHub that is unknown or unreachable never reads as approved', () => {
  it('without an account for the host, asking GitHub nothing', async () => {
    const h = harness([]);
    const result = await gate(h, project(h));
    expect([result.state, result.data['reason']]).toEqual(['unknown', 'notSignedIn']);
    expect(result.summary).toBe('QA: not signed in to github.com');
    expect(h.github.calls).toEqual([]);
  });

  it('without a repository for the Project', async () => {
    const h = harness();
    const result = await gate(h, project(h, { check: 'QA' }, null));
    expect([result.state, result.data['reason']]).toEqual(['unknown', 'noRepository']);
    expect(result.link).not.toBeNull();
  });

  it.each([
    ['notSignedIn', suiteError('AUTH_FAILED', 'expired', { data: { reason: 'expired' } })],
    ['rateLimited', suiteError('RATE_LIMITED', 'used up')],
    [
      'notInstalled',
      suiteError('REMOTE_FORBIDDEN', 'not installed', { data: { reason: 'appNotInstalled' } }),
    ],
    ['notSignedIn', suiteError('REMOTE_FORBIDDEN', 'SAML', { data: { reason: 'ssoRequired' } })],
    ['unreachable', suiteError('CONNECTION_REFUSED', 'refused')],
    ['unreachable', suiteError('EGRESS_DENIED', 'denied')],
    ['unreachable', suiteError('IO_ERROR', 'GitHub sent an unexpected answer')],
  ] as const)('%s when GitHub answers %o', async (reason, error) => {
    const h = harness();
    const projectId = project(h);
    github(h, { pulls: [merged({ mergeSha: D })], runs: [run()], reviews: [review()] });
    h.github.failNext('reviews', error);
    expect(await stateOf(h, projectId)).toEqual(['unknown', reason]);
  });

  it("when the account's rate limit is used up, without waiting or asking GitHub", async () => {
    const h = harness();
    const projectId = project(h);
    h.github.rateLimits.set(ana.id, { remaining: 0, resetAt: '2026-10-21T10:30:00Z' });
    expect(await stateOf(h, projectId)).toEqual(['unknown', 'rateLimited']);
    expect(h.github.calls).toEqual([]);
    // Once the window has reset, it asks again.
    h.github.rateLimits.set(ana.id, { remaining: 0, resetAt: '2026-10-21T09:30:00Z' });
    github(h, { pulls: [] });
    expect(await stateOf(h, projectId)).toEqual(['none', null]);
  });

  it("when this App's check runs can't be told from others'", async () => {
    const h = harness();
    const projectId = project(h);
    github(h, { pulls: [merged({ mergeSha: D })], runs: [run({ appClientId: null })], reviews: [review()] });
    expect(await stateOf(h, projectId)).toEqual(['unknown', 'noAppIdentity']);
    h.accounts.clientId = null;
    github(h, { pulls: [merged({ mergeSha: D })], runs: [run()], reviews: [review()] });
    expect(await stateOf(h, projectId)).toEqual(['unknown', 'noAppIdentity']);
  });
});

describe('the result', () => {
  it('keeps the summary to one line of at most 500 characters', async () => {
    const h = harness();
    const projectId = project(h);
    const long = `release/${'x'.repeat(240)}`;
    github(h, {
      pulls: [merged({ mergeSha: D, baseRef: `main/${'y'.repeat(240)}` })],
      runs: [run({}, long)],
      reviews: [review()],
    });
    const result = await gate(h, projectId);
    expect(result.state).toBe('stale');
    expect(result.summary.length).toBeLessThanOrEqual(500);
  });

  it('links a branch it could not resolve by the branch', async () => {
    const h = harness([]);
    const result = await gate(h, project(h), { branch: 'main' });
    expect(parseDeepLink(result.link!, brand.executableName).payload).toEqual({ branch: 'main' });
  });
});

describe('the mode', () => {
  const services = (h: Harness) => ({ store: h.store }) as unknown as CoreServices;
  const env = (projectId: string, environmentKey: string): ReleaseGateRequest => ({
    projectId,
    environmentKey,
    ref: { sha: D },
  });

  it("is the project file's review.gates entry, else advisory for production and off for the rest", () => {
    const h = harness();
    const plain = project(h);
    expect(gateMode(h.store, plain, 'production')).toBe('advisory');
    expect(gateMode(h.store, plain, 'staging')).toBe('off');
    expect(gateMode(h.store, plain, 'nowhere')).toBe('off');
    const set = project(h, { gates: { production: 'required', staging: 'advisory', nowhere: 'required' } });
    expect(gateMode(h.store, set, 'production')).toBe('required');
    expect(gateMode(h.store, set, 'staging')).toBe('advisory');
    const off = project(h, { gates: { production: 'off' } });
    expect(gateMode(h.store, off, 'production')).toBe('off');
  });

  it("ignores an unreadable entry, keeping the default, even when the rest of the section doesn't parse", () => {
    const h = harness();
    expect(gateMode(h.store, project(h, { gates: { production: 'sometimes' } }), 'production')).toBe(
      'advisory',
    );
    const broken = project(h, { checklists: 'not a list', gates: { staging: 'required' } });
    expect(gateMode(h.store, broken, 'staging')).toBe('required');
  });

  it("is the provider's: null when off, so the registry gives no result", () => {
    const h = harness();
    const projectId = project(h, { gates: { staging: 'required' } });
    expect(reviewGate.id).toBe('review');
    expect(reviewGate.mode(env(projectId, 'production'), services(h))).toBe('advisory');
    expect(reviewGate.mode(env(projectId, 'staging'), services(h))).toBe('required');
    expect(reviewGate.mode({ ...env(projectId, 'local') }, services(h))).toBeNull();
  });

  it('throws NOT_FOUND for an unknown Project, which the registry counts as required', () => {
    const h = harness();
    expect(() => gateMode(h.store, 'nope', 'production')).toThrow(/not found/);
  });
});
