import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  captureRow,
  findingRow,
  harness,
  sessionEvents,
  shop,
  type Harness,
} from '#core/applets/review/__tests__/fakes';
import { base64, fixture } from './images';

// Review Phase 2 plan §3.4, "Retention" (Q7): a closed pull request's screenshots go review.evidence.retentionDays
// (90; 7–365) after it closed, when the watcher ticks and at core start; its sessions go after the longer of that and
// 90 days, so pruning a session never takes its evidence before the retention the user chose.

const DAY = 24 * 60 * 60 * 1000;

let root: string;
let h: Harness;
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'suite-review-retention-'));
  h = harness(undefined, path.join(root, 'review', 'evidence'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const files = (): string[] => readdirSync(h.evidenceDir);
const later = (days: number) => {
  h.clock.now = new Date(h.clock.now.getTime() + days * DAY);
};

/** A session on #131 with a screenshot, whose pull request the next refresh finds closed. */
async function closedWithEvidence() {
  const session = await h.service.sessions.start(
    { repository: shop, number: 131, checklist: { kind: 'builtIn' } },
    h.signal,
  );
  const shot = await h.service.evidence.add({
    sessionId: session.id,
    stepId: session.steps[0]!.id,
    data: base64(fixture('screenshot.png')),
  });
  h.github.pullRequests.splice(1, 1);
  await h.service.pulls.list(shop, 'all', h.signal);
  return { session, shot };
}

describe('evidence retention', () => {
  it("deletes a closed pull request's screenshots 90 days after it closed, keeping the session", async () => {
    const { session } = await closedWithEvidence();
    const open = await h.service.sessions.start(
      { repository: shop, number: 128, checklist: { kind: 'file', id: 'smoke' } },
      h.signal,
    );
    const kept = await h.service.evidence.add({
      sessionId: open.id,
      stepId: 'refunds',
      data: base64(fixture('lossy.webp')),
    });

    later(89);
    await h.service.evidence.prune();
    expect(h.service.evidence.list(session.id)).toHaveLength(1);

    later(2);
    await h.service.evidence.prune();
    expect(h.service.evidence.list(session.id)).toEqual([]);
    expect(h.store.reviewSessions.get(session.id)).not.toBeNull();
    expect(h.service.evidence.list(open.id)).toEqual([kept]);
    expect(files()).toEqual([`${kept.id}.webp`]);
    expect(sessionEvents(h).at(-1)).toEqual({ sessionId: session.id, reason: 'updated' });
  });

  it("deletes a closed pull request's captures with its screenshots (review Phase 3 plan §3.1.6)", async () => {
    const { session, shot } = await closedWithEvidence();
    h.store.reviewCaptures.insert(captureRow(session, shot.stepId, { evidenceId: shot.id }));
    later(89);
    await h.service.evidence.prune();
    expect(h.service.captures.list(session.id)).toHaveLength(1);
    later(2);
    await h.service.evidence.prune();
    expect(h.service.captures.list(session.id)).toEqual([]);
  });

  it("deletes a closed pull request's findings with its screenshots (WP 14.14a)", async () => {
    const { session, shot } = await closedWithEvidence();
    h.store.reviewFindings.insert(findingRow(session, shot.stepId, { evidenceId: shot.id }));
    later(89);
    await h.service.evidence.prune();
    expect(h.store.reviewFindings.count(session.id)).toBe(1);
    later(2);
    await h.service.evidence.prune();
    expect(h.store.reviewFindings.count(session.id)).toBe(0);
  });

  it('follows review.evidence.retentionDays', async () => {
    h.store.settings.set('review.evidence.retentionDays', 7);
    const { session } = await closedWithEvidence();
    later(8);
    await h.service.evidence.prune();
    expect(h.service.evidence.list(session.id)).toEqual([]);
  });

  it('runs with the sweep at core start', async () => {
    const { session } = await closedWithEvidence();
    later(91);
    await h.service.evidence.sweep();
    expect(h.service.evidence.list(session.id)).toEqual([]);
    expect(files()).toEqual([]);
  });
});

describe('session retention', () => {
  it('prunes a closed session after the longer of 90 days and the evidence retention', async () => {
    h.store.settings.set('review.evidence.retentionDays', 120);
    const { session } = await closedWithEvidence();
    later(100);
    await h.service.pulls.list(shop, 'all', h.signal);
    expect(h.store.reviewSessions.get(session.id)).not.toBeNull();
    later(21);
    await h.service.pulls.list(shop, 'all', h.signal);
    expect(h.store.reviewSessions.get(session.id)).toBeNull();
  });

  it("deletes a pruned session's files with its rows", async () => {
    // Longer than the sessions' 90 days, so the evidence's own retention hasn't run first.
    h.store.settings.set('review.evidence.retentionDays', 365);
    const { session } = await closedWithEvidence();
    expect(files()).toHaveLength(1);
    later(366);
    await h.service.pulls.list(shop, 'all', h.signal);
    expect(h.store.reviewSessions.get(session.id)).toBeNull();
    await vi.waitFor(() => expect(files()).toEqual([]));
  });

  it('still keeps sessions 90 days when screenshots go sooner', async () => {
    h.store.settings.set('review.evidence.retentionDays', 30);
    const { session } = await closedWithEvidence();
    later(60);
    await h.service.pulls.list(shop, 'all', h.signal);
    expect(h.store.reviewSessions.get(session.id)).not.toBeNull();
    later(31);
    await h.service.pulls.list(shop, 'all', h.signal);
    expect(h.store.reviewSessions.get(session.id)).toBeNull();
  });
});
