import { brand } from '@suite/brand';
import { parseDeepLink, suiteError, type RepoRef } from '@suite/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { scheduleTicks } from '../watch';
import { ana, harness, PROJECT_FILE, sha, shop, type Harness } from './fakes';

// Review Phase 2 plan §3.3 (REVIEW-10): the core's watcher reads the tested pull requests every
// review.refreshMinutes and notifies when one gets new commits, a new base, or is merged. It only reads: it never
// posts to GitHub, never starts a session or a run, keeps 500 requests of the rate limit in reserve, and pauses an
// account that ran out until its limit resets. Each tick also applies the screenshots' retention (#302).

afterEach(() => {
  vi.useRealTimers();
});

const docs: RepoRef = { host: 'github.com', owner: 'acme', name: 'docs' };

/** The base branch's project file with `refunds` scoped to app/Refunds/**, so a comparison names steps to re-test. */
const SCOPED = JSON.stringify({
  ...(JSON.parse(PROJECT_FILE) as object),
  review: {
    checklists: [
      {
        id: 'smoke',
        name: 'Smoke test',
        default: true,
        steps: [
          'Sign in as the seeded admin',
          { id: 'refunds', title: 'Refund two orders at once', paths: ['app/Refunds/**'] },
        ],
      },
    ],
  },
});

/** A harness whose GitHub fails the test on any write: the watcher only reads. */
function watching(): Harness {
  const h = harness();
  h.github.files.set('main', SCOPED);
  h.github.files.set('release/1.x', SCOPED);
  for (const method of ['createReview', 'createCheckRun', 'createStatus', 'upsertComment'] as const)
    h.github[method] = () => Promise.reject(new Error(`The watcher wrote to GitHub (${method})`));
  return h;
}

const start = (h: Harness, number = 128, repository: RepoRef = shop) =>
  h.service.sessions.start({ repository, number, checklist: { kind: 'file', id: 'smoke' } }, h.signal);

/** Passes every step: the steps to re-test are answered ones (security review of #301). */
async function passAll(h: Harness, sessionId: string): Promise<void> {
  for (const step of (await h.service.sessions.get(sessionId, h.signal)).steps)
    h.service.sessions.setStep({ sessionId, stepId: step.id, result: 'pass' });
}

const pull = (h: Harness, number: number) => h.github.pullRequests.find((p) => p.number === number)!;

const tick = (h: Harness) => h.service.watch.tick(h.signal);

const calls = (h: Harness, method: string) => h.github.calls.filter((call) => call === method).length;

const link = (url: string | null) => (url === null ? null : parseDeepLink(url, brand.executableName));

/** GitHub's open list as it is: the pull requests not closed. */
function openOnly(h: Harness): void {
  const all = h.github.pulls.bind(h.github);
  h.github.pulls = async (...args) => (await all(...args)).filter((p) => pull(h, p.number).state === 'open');
}

describe('the watcher (plan §3.3)', () => {
  it('notifies once when a tested pull request gets new commits, with what Update would re-test, across restarts', async () => {
    const h = watching();
    const session = await start(h);
    await passAll(h, session.id);
    pull(h, 128).headSha = sha('b');
    pull(h, 128).title = 'Add bulk refunds';
    h.github.comparisons.set(`${sha('a')}...${sha('b')}`, {
      status: 'ahead',
      aheadBy: 3,
      files: ['app/Refunds/Totals.php'],
      truncated: false,
    });
    await tick(h);

    expect(h.notifications).toHaveLength(1);
    const [posted] = h.notifications;
    expect(posted).toMatchObject({
      applet: 'review',
      level: 'info',
      title: 'acme/shop#128 Add bulk refunds has new commits',
      body: '3 new commits since you tested aaaaaaa · 1 step to re-test',
      projectId: null,
      environmentKey: null,
    });
    expect(link(posted!.link)).toMatchObject({
      commandId: 'review.testPullRequest',
      payload: { pr: 'https://github.com/acme/shop/pull/128' },
    });
    // The session follows the pull request, so windows show the new head and title.
    expect(h.store.reviewSessions.get(session.id)).toMatchObject({
      headSha: sha('b'),
      testedSha: sha('a'),
      title: 'Add bulk refunds',
      notifiedSha: sha('b'),
    });
    expect(h.events).toContainEqual({
      event: 'review.sessions.changed',
      payload: { sessionId: session.id, reason: 'updated' },
    });

    await tick(h);
    await h.restarted().watch.tick(h.signal);
    expect(h.notifications).toHaveLength(1);

    pull(h, 128).headSha = sha('c');
    await tick(h);
    expect(h.notifications.map((n) => n.title)).toEqual([
      'acme/shop#128 Add bulk refunds has new commits',
      'acme/shop#128 Add bulk refunds has new commits',
    ]);
    // GitHub couldn't compare a force-pushed head: every step is re-tested.
    expect(h.notifications[1]!.body).toBe('New commits since you tested aaaaaaa · 2 steps to re-test');
    expect(h.github.posts).toEqual([]);
  });

  it('notifies a new base once, saying whether the tester signed it off', async () => {
    const h = watching();
    const tested = await start(h);
    pull(h, 128).baseRef = 'release/2.x';
    await tick(h);
    expect(h.notifications).toMatchObject([
      {
        title: 'acme/shop#128 Pull request 128 now targets release/2.x',
        body: 'You tested it against main.',
      },
    ]);
    expect(h.store.reviewSessions.get(tested.id)).toMatchObject({
      currentBaseRef: 'release/2.x',
      notifiedBase: 'release/2.x',
    });
    await tick(h);
    expect(h.notifications).toHaveLength(1);

    const signed = await start(h, 131);
    h.store.reviewSessions.update(signed.id, { state: 'submitted', updatedAt: h.clock.now.toISOString() });
    pull(h, 131).baseRef = 'release/2.x';
    await tick(h);
    expect(h.notifications[1]).toMatchObject({
      title: 'acme/shop#131 Pull request 131 now targets release/2.x',
      body: 'You signed it off for main.',
    });
  });

  it('notifies a merge with the approval link, and nothing for a pull request closed without merging', async () => {
    const h = watching();
    openOnly(h);
    const merged = await start(h, 128);
    const closed = await start(h, 134);
    Object.assign(pull(h, 128), { state: 'closed', merged: true, mergeSha: sha('e') });
    Object.assign(pull(h, 134), { state: 'closed', merged: false });
    await tick(h);

    expect(h.notifications).toHaveLength(1);
    expect(h.notifications[0]).toMatchObject({
      title: 'acme/shop#128 Pull request 128 was merged',
      body: 'You tested aaaaaaa.',
    });
    expect(link(h.notifications[0]!.link)).toMatchObject({
      commandId: 'review.approvalFor',
      payload: { sha: sha('e') },
    });
    // Both are closed now, which starts the prune clock, and neither is read again.
    for (const id of [merged.id, closed.id])
      expect(h.store.reviewSessions.get(id)?.closedAt).toBe(h.clock.now.toISOString());
    expect(h.store.reviewSessions.get(merged.id)?.notifiedMerged).toBe(true);
    const reads = calls(h, 'pull');
    await tick(h);
    expect(calls(h, 'pull')).toBe(reads);
    expect(h.notifications).toHaveLength(1);
  });

  it('watches at most 50 sessions changed in the last 30 days, on hosts with an account, one list per repository', async () => {
    const h = watching();
    openOnly(h);
    const first = h.store.reviewSessions.get((await start(h)).id)!;
    h.store.reviewSessions.remove(first.id);
    const at = (daysAgo: number) => new Date(h.clock.now.getTime() - daysAgo * 86_400_000).toISOString();
    for (let i = 0; i < 60; i++)
      h.store.reviewSessions.insert({ ...first, id: `s-${i}`, number: 200 + i, updatedAt: at(1) });
    h.store.reviewSessions.insert({ ...first, id: 'old', number: 300, updatedAt: at(31) });
    h.store.reviewSessions.insert({
      ...first,
      id: 'elsewhere',
      number: 301,
      repository: { host: 'ghe.acme.test', owner: 'acme', name: 'shop' },
    });
    const reads = calls(h, 'pull');
    await tick(h);
    // None is in the open list: each watched one is read once, to see whether it was merged.
    expect(calls(h, 'pull') - reads).toBe(50);
    expect(calls(h, 'pulls')).toBe(1);
    expect(h.store.reviewSessions.get('old')?.closedAt).toBe(h.clock.now.toISOString());
  });

  it('keeps 500 requests in reserve, and pauses an account that ran out until its limit resets', async () => {
    const h = watching();
    await start(h, 128);
    await start(h, 128, docs);
    const later = (minutes: number) => new Date(h.clock.now.getTime() + minutes * 60_000).toISOString();

    h.github.rateLimits.set(ana.id, { remaining: 499, resetAt: later(10) });
    await tick(h);
    expect(calls(h, 'pulls')).toBe(0);
    h.github.rateLimits.set(ana.id, { remaining: 499, resetAt: later(-1) });
    await tick(h);
    expect(calls(h, 'pulls')).toBe(2);

    h.github.rateLimits.clear();
    h.github.failNext(
      'pulls',
      suiteError('RATE_LIMITED', "github.com's rate limit is used up", { data: { resetAt: later(10) } }),
    );
    await tick(h);
    // The second repository waits too: nothing retries within a tick.
    expect(calls(h, 'pulls')).toBe(3);
    await tick(h);
    expect(calls(h, 'pulls')).toBe(3);
    h.clock.now = new Date(later(11));
    await tick(h);
    expect(calls(h, 'pulls')).toBe(5);
    expect(h.notifications).toEqual([]);
  });

  it('polls nothing at 0 minutes, and applies the screenshots’ retention on every tick', async () => {
    const h = watching();
    await start(h);
    const prune = vi.spyOn(h.service.evidence, 'prune');
    h.store.settings.set('review.refreshMinutes', 0);
    const before = h.github.calls.length;
    await tick(h);
    expect(h.github.calls.length).toBe(before);
    expect(prune).toHaveBeenCalledTimes(1);
    h.store.settings.set('review.refreshMinutes', 5);
    await tick(h);
    expect(prune).toHaveBeenCalledTimes(2);
    expect(calls(h, 'pulls')).toBe(1);
  });

  it('logs a repository it can’t read and goes on with the others', async () => {
    const h = watching();
    await start(h, 128);
    await start(h, 131, docs);
    pull(h, 131).headSha = sha('d');
    const all = h.github.pulls.bind(h.github);
    h.github.pulls = (accountId, repository, signal) =>
      repository.name === 'shop'
        ? Promise.reject(suiteError('NOT_FOUND', 'github.com has no such item'))
        : all(accountId, repository, signal);
    await tick(h);
    expect(calls(h, 'pulls')).toBe(1);
    expect(h.notifications.map((n) => n.title)).toEqual(['acme/docs#131 Pull request 131 has new commits']);
    expect(h.notifications[0]!.body).toBe('New commits since you tested aaaaaaa · nothing to re-test');
  });
});

describe('scheduleTicks', () => {
  it('ticks a minute after start, then every review.refreshMinutes as it is then, until closed', async () => {
    vi.useFakeTimers();
    let minutes = 5;
    let ticks = 0;
    const handle = scheduleTicks(
      () => {
        ticks++;
        return Promise.resolve();
      },
      () => minutes,
    );
    await vi.advanceTimersByTimeAsync(59_999);
    expect(ticks).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(ticks).toBe(1);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(ticks).toBe(2);
    // At 0 it wakes every minute, polling nothing, so turning it on again takes effect within one.
    minutes = 0;
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(ticks).toBe(3);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(ticks).toBe(4);
    handle.close();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(ticks).toBe(4);
  });

  it('keeps ticking after a tick fails, and aborts the running one when closed', async () => {
    vi.useFakeTimers();
    const signals: AbortSignal[] = [];
    const handle = scheduleTicks(
      (signal) => {
        signals.push(signal);
        return Promise.reject(new Error('offline'));
      },
      () => 1,
    );
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(signals).toHaveLength(2);
    handle.close();
    expect(signals[1]!.aborted).toBe(true);
  });
});
