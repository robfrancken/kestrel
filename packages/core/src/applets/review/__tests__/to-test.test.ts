import { suiteError, type RepoRef } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import type { RawSearchPull } from '../github/api';
import { ana, harness as base, PROJECT_FILE, sha, shop, type Harness } from './fakes';

// Review Phase 2 plan §3.8 (REVIEW-16): Home's *Pull requests to test*. Tested pull requests with new commits or a new
// base come first, then those whose review is requested from the user (GitHub's search, one per account, at most once
// a minute), then those being tested with steps unanswered; each pull request once, newest first within a reason, at
// most 20. A host whose search failed is named, so Home can say the list may miss some.

const docs: RepoRef = { host: 'github.com', owner: 'acme', name: 'docs' };

/** #134 targets release/1.x, which has the project file too. */
function harness(...args: Parameters<typeof base>): Harness {
  const h = base(...args);
  h.github.files.set('release/1.x', PROJECT_FILE);
  return h;
}

const start = (h: Harness, number: number) =>
  h.service.sessions.start({ repository: shop, number, checklist: { kind: 'file', id: 'smoke' } }, h.signal);

const searched = (number: number, updatedAt: string, repository: RepoRef = docs): RawSearchPull => ({
  repository,
  number,
  title: `Requested ${number}`,
  url: `https://github.com/${repository.owner}/${repository.name}/pull/${number}`,
  updatedAt,
});

const toTest = (h: Harness) => h.service.pulls.toTest(h.signal);

const searches = (h: Harness) => h.github.calls.filter((call) => call === 'searchRequested').length;

describe('review.pulls.toTest (plan §3.8)', () => {
  it('orders new commits and new bases, then review requests, then testing, newest first, each once', async () => {
    const h = harness();
    const moved = await start(h, 128);
    const retargeted = await start(h, 131);
    const testing = await start(h, 134);
    const later = (minutes: number) => new Date(h.clock.now.getTime() + minutes * 60_000).toISOString();
    h.store.reviewSessions.update(moved.id, { headSha: sha('b'), updatedAt: later(1) });
    h.store.reviewSessions.update(retargeted.id, { currentBaseRef: 'release/2.x', updatedAt: later(2) });
    h.store.reviewSessions.update(testing.id, { updatedAt: later(3) });
    h.github.searched = [
      searched(140, later(4)),
      searched(141, later(5)),
      // Requested and tested with new commits: listed once, for its new commits.
      searched(128, later(6), shop),
    ];

    const { items, truncated, unreachable } = await toTest(h);
    expect(items.map((item) => [item.repository.name, item.number, item.reason])).toEqual([
      ['shop', 128, 'newCommits'],
      ['shop', 131, 'baseChanged'],
      ['docs', 141, 'requested'],
      ['docs', 140, 'requested'],
      ['shop', 134, 'testing'],
    ]);
    expect(items[0]).toEqual({
      repository: shop,
      number: 128,
      title: 'Pull request 128',
      url: 'https://github.com/acme/shop/pull/128',
      reason: 'newCommits',
      updatedAt: later(1),
      testedSha: sha('a'),
      headSha: sha('b'),
    });
    expect(items[2]).toMatchObject({
      testedSha: null,
      headSha: null,
      url: 'https://github.com/acme/docs/pull/141',
    });
    expect(truncated).toBe(false);
    expect(unreachable).toEqual([]);
  });

  it('leaves out sessions signed off with nothing new, closed, superseded, or on a host without an account', async () => {
    const h = harness();
    const signed = await start(h, 128);
    h.store.reviewSessions.update(signed.id, { state: 'submitted', updatedAt: h.clock.now.toISOString() });
    const closed = await start(h, 131);
    h.store.reviewSessions.update(closed.id, {
      headSha: sha('b'),
      closedAt: h.clock.now.toISOString(),
      updatedAt: h.clock.now.toISOString(),
    });
    const old = await start(h, 134);
    await h.service.sessions.start(
      { repository: shop, number: 134, checklist: { kind: 'file', id: 'smoke' }, restart: true },
      h.signal,
    );
    h.store.reviewSessions.update(old.id, { headSha: sha('b'), updatedAt: h.clock.now.toISOString() });
    const row = h.store.reviewSessions.get(old.id)!;
    h.store.reviewSessions.insert({
      ...row,
      id: 'elsewhere',
      state: 'open',
      repository: { host: 'ghe.acme.test', owner: 'acme', name: 'shop' },
    });
    const { items } = await toTest(h);
    // Only #134's new session, whose steps aren't answered yet.
    expect(items.map((item) => [item.number, item.reason])).toEqual([[134, 'testing']]);

    const none = harness([]);
    expect(await toTest(none)).toEqual({ items: [], truncated: false, unreachable: [] });
    expect(none.github.calls).toEqual([]);
  });

  it('lists at most 20 and says there are more', async () => {
    const h = harness();
    h.github.searched = Array.from({ length: 25 }, (_, i) =>
      searched(200 + i, new Date(h.clock.now.getTime() + i * 1000).toISOString()),
    );
    const { items, truncated } = await toTest(h);
    expect(items).toHaveLength(20);
    expect(items[0]!.number).toBe(224);
    expect(truncated).toBe(true);
  });

  it('names a host whose search failed, and asks GitHub’s search at most once a minute per account', async () => {
    const h = harness();
    await start(h, 128);
    h.github.failNext('searchRequested', suiteError('RATE_LIMITED', "github.com's rate limit is used up"));
    const failed = await toTest(h);
    expect(failed.unreachable).toEqual([ana.host]);
    expect(failed.items.map((item) => item.number)).toEqual([128]);

    h.github.searched = [searched(140, h.clock.now.toISOString())];
    await toTest(h);
    await toTest(h);
    expect(searches(h)).toBe(2);
    h.clock.now = new Date(h.clock.now.getTime() + 61_000);
    expect((await toTest(h)).items.map((item) => item.number)).toEqual([140, 128]);
    expect(searches(h)).toBe(3);
  });
});
