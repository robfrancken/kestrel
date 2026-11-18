import { describe, expect, it, afterEach } from 'vitest';

import { D, github, H, merged, MERGE, project, removeProjects, review, run } from './approval-fixtures';
import { harness, shop } from './fakes';

// Review Phase 2 plan §3.7 and §6.5: review.approvals.forCommit, the lookup the release gate is built from. A Project
// (its repository, its check, and its mode with an environment key) or a repository; a commit or a branch.

afterEach(removeProjects);

describe('review.approvals.forCommit', () => {
  it('describes the pull request, its record and its approver for a repository and a commit', async () => {
    const h = harness();
    github(h, { pulls: [merged({ mergeSha: D })], runs: [run()], reviews: [review()] });
    expect(await h.service.approvals.forCommit({ repository: shop, sha: D }, h.signal)).toEqual({
      repository: shop,
      sha: D,
      state: 'approved',
      reason: null,
      mode: null,
      summary: 'QA: approved by @ana on eeeeeee (#128, base main), 2 h ago',
      pull: {
        number: 128,
        title: 'Add bulk refunds',
        url: 'https://github.com/acme/shop/pull/128',
        state: 'merged',
        headSha: H,
        baseRef: 'main',
        mergeSha: D,
      },
      record: {
        kind: 'checkRun',
        name: 'QA',
        conclusion: 'success',
        sha: H,
        base: 'main',
        url: expect.stringMatching(/^https:\/\/github\.com\/acme\/shop\/runs\//) as string,
        at: '2026-10-21T08:00:00Z',
      },
      approvedBy: {
        login: 'ana',
        at: '2026-10-21T08:00:00Z',
        url: expect.stringContaining('#pullrequestreview-') as string,
      },
      range: null,
    });
  });

  it('resolves a branch to its head, and refuses one GitHub lacks', async () => {
    const h = harness();
    h.github.branches.set('main', { sha: D, protected: null, checks: null, skippedChecks: 0 });
    github(h, { pulls: [merged({ mergeSha: D })], runs: [run()], reviews: [review()] });
    expect(await h.service.approvals.forCommit({ repository: shop, branch: 'main' }, h.signal)).toMatchObject(
      {
        sha: D,
        state: 'approved',
      },
    );
    await expect(
      h.service.approvals.forCommit({ repository: shop, branch: 'gone' }, h.signal),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it("takes the Project's repository and check, and its mode only with an environment key", async () => {
    const h = harness();
    const projectId = project(h, { check: 'Design', gates: { production: 'required' } });
    github(h, {
      pulls: [merged({ mergeSha: D })],
      runs: [run(), run({ name: 'Design' })],
      reviews: [review()],
    });
    const withEnvironment = await h.service.approvals.forCommit(
      { projectId, environmentKey: 'production', sha: D },
      h.signal,
    );
    expect(withEnvironment).toMatchObject({ repository: shop, mode: 'required', record: { name: 'Design' } });
    expect(withEnvironment.summary).toMatch(/^Design: approved/);
    expect((await h.service.approvals.forCommit({ projectId, sha: D }, h.signal)).mode).toBeNull();
  });

  it("refuses a Project it doesn't know", async () => {
    const h = harness();
    await expect(
      h.service.approvals.forCommit({ projectId: 'nope', sha: D }, h.signal),
    ).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('checks that the App reaches the repository before reading it', async () => {
    const h = harness();
    github(h, { pulls: [] });
    await h.service.approvals.forCommit({ repository: shop, sha: D }, h.signal);
    expect(h.github.calls.slice(0, 2)).toEqual(['repository', 'commitPulls']);
  });

  it('answers as the gate does: one function behind both (plan choice 15)', async () => {
    const h = harness();
    const projectId = project(h);
    github(h, { pulls: [merged({ mergeSha: MERGE })], runs: [run()], reviews: [review()] }, H);
    const status = await h.service.approvals.forCommit(
      { projectId, environmentKey: 'production', sha: H },
      h.signal,
    );
    const result = await h.service.approvals.gate(
      { projectId, environmentKey: 'production', ref: { sha: H } },
      'advisory',
      h.signal,
    );
    expect([result.state, result.summary, result.data['reason']]).toEqual([
      status.state,
      status.summary,
      status.reason,
    ]);
  });
});
