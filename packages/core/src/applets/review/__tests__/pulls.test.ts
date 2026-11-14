import { PULL_BODY_MAX, PULL_TITLE_MAX } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { harness, sha, shop } from './fakes';

// Review design §2.1 item 4: the open pull requests, filtered by All open, Review requested (team requests included,
// from GitHub's search) and Mine; one pull request's detail; and the tester's last session on each.

describe('review.pulls.list', () => {
  it('needs an account for the repository host', async () => {
    const h = harness([]);
    await expect(h.service.pulls.list(shop, 'all', h.signal)).rejects.toMatchObject({
      code: 'ACCOUNT_REQUIRED',
      data: { host: 'github.com' },
    });
  });

  it('filters the open pull requests, newest update first', async () => {
    const h = harness();
    h.github.pullRequests[1]!.updatedAt = '2026-10-21T09:30:00.000Z';
    h.github.pullRequests[2]!.author.login = 'Ana';
    const all = await h.service.pulls.list(shop, 'all', h.signal);
    expect(all.map((p) => p.number)).toEqual([131, 128, 134]);
    expect(all.find((p) => p.number === 128)).toMatchObject({
      repository: shop,
      reviewRequestedFromMe: true,
      mine: false,
      lastSession: null,
    });
    expect((await h.service.pulls.list(shop, 'reviewRequested', h.signal)).map((p) => p.number)).toEqual([
      128,
    ]);
    // Logins compare without case, as GitHub's do.
    expect((await h.service.pulls.list(shop, 'mine', h.signal)).map((p) => p.number)).toEqual([134]);
  });

  it("shows the tester's current session on its pull request", async () => {
    const h = harness();
    const session = await h.service.sessions.start(
      { repository: shop, number: 128, checklist: { kind: 'builtIn' } },
      h.signal,
    );
    const [pull] = (await h.service.pulls.list(shop, 'reviewRequested', h.signal)).filter(
      (p) => p.number === 128,
    );
    expect(pull?.lastSession).toEqual({ id: session.id, testedSha: sha('a'), verdict: null, state: 'open' });
  });

  it('marks sessions of pull requests that closed, and prunes them 90 days later', async () => {
    const h = harness();
    const session = await h.service.sessions.start(
      { repository: shop, number: 131, checklist: { kind: 'builtIn' } },
      h.signal,
    );
    h.github.pullRequests.splice(1, 1);
    await h.service.pulls.list(shop, 'all', h.signal);
    expect(h.store.reviewSessions.get(session.id)?.closedAt).toBe('2026-10-21T10:00:00.000Z');
    h.clock.now = new Date('2027-01-18T10:00:00.000Z'); // 89 days later
    await h.service.pulls.list(shop, 'all', h.signal);
    expect(h.store.reviewSessions.get(session.id)).not.toBeNull();
    h.clock.now = new Date('2027-01-20T10:00:00.000Z');
    await h.service.pulls.list(shop, 'all', h.signal);
    expect(h.store.reviewSessions.get(session.id)).toBeNull();
  });

  it('forgets that a pull request closed when it is open again', async () => {
    const h = harness();
    const session = await h.service.sessions.start(
      { repository: shop, number: 131, checklist: { kind: 'builtIn' } },
      h.signal,
    );
    const [reopened] = h.github.pullRequests.splice(1, 1);
    await h.service.pulls.list(shop, 'all', h.signal);
    h.github.pullRequests.push(reopened!);
    await h.service.pulls.list(shop, 'all', h.signal);
    expect(h.store.reviewSessions.get(session.id)?.closedAt).toBeNull();
  });

  it("can't tell a closed pull request from one past the 100 most recent, so marks nothing then", async () => {
    const h = harness();
    const session = await h.service.sessions.start(
      { repository: shop, number: 131, checklist: { kind: 'builtIn' } },
      h.signal,
    );
    const template = h.github.pullRequests[0]!;
    h.github.pullRequests = Array.from({ length: 100 }, (_, i) => ({ ...template, number: 1000 + i }));
    await h.service.pulls.list(shop, 'all', h.signal);
    expect(h.store.reviewSessions.get(session.id)?.closedAt).toBeNull();
  });
});

describe('review.pulls.get', () => {
  it('answers the detail, with the body and title capped', async () => {
    const h = harness();
    Object.assign(h.github.pullRequests[0]!, {
      body: 'b'.repeat(PULL_BODY_MAX + 10),
      title: 't'.repeat(PULL_TITLE_MAX + 10),
    });
    const detail = await h.service.pulls.get(shop, 128, h.signal);
    expect(detail).toMatchObject({ number: 128, commits: 3, changedFiles: 5, mine: false, baseRef: 'main' });
    expect(detail.body).toHaveLength(PULL_BODY_MAX);
    expect(detail.title).toHaveLength(PULL_TITLE_MAX);
  });

  it("passes GitHub's NOT_FOUND on", async () => {
    const h = harness();
    await expect(h.service.pulls.get(shop, 99_999, h.signal)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
