import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  EXPLORE_COMMENT_MARKER,
  NOTES_PER_SESSION_MAX,
  NOTE_TEXT_MAX,
  POSTED_BODY_MAX,
  PREVIEW_TTL_MS,
} from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { base64, fixture } from '../evidence/__tests__/images';
import { captureRow, harness, projectData, sessionEvents, shop, type Harness } from './fakes';

// Review Phase 3 plan §3.2.1 (PR 9, REVIEW-19): an exploratory session has a charter, a time box and one step; the
// core keeps its timer, so two windows agree; the tester takes notes; the wrap-up posts one comment after its preview
// (Q8: no review, check, status, approval or timeline entry), escaped as Phase 2's posted text (review focus 7).

const MINUTE = 60_000;
let roots: string[] = [];
afterEach(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
  roots = [];
});

const later = (h: Harness, ms: number) => {
  h.clock.now = new Date(h.clock.now.getTime() + ms);
};

async function explore(h: Harness, options: { projectId?: string } = {}) {
  return h.service.sessions.start(
    {
      repository: shop,
      number: 128,
      checklist: {
        kind: 'explore',
        charter: 'Explore refunds with partial payments\nto find rounding errors',
        minutes: 60,
      },
      ...(options.projectId === undefined ? {} : { projectId: options.projectId, environmentKey: 'local' }),
    },
    h.signal,
  );
}

describe('starting an exploratory session', () => {
  it('has one step, the charter, no checkboxes from the pull request, and a stopped timer', async () => {
    const h = harness();
    h.github.pullRequests[0]!.body = '- [ ] Check the totals';
    const session = await explore(h);
    expect(session).toMatchObject({
      checklist: { kind: 'explore', name: 'Exploratory session' },
      steps: [
        {
          id: 'charter',
          title: 'Explore refunds with partial payments',
          detail: 'Explore refunds with partial payments\nto find rounding errors',
        },
      ],
      explore: {
        charter: 'Explore refunds with partial payments\nto find rounding errors',
        minutes: 60,
        runningSince: null,
        elapsedMs: 0,
      },
      mode: 'qa',
    });
  });

  it('starts over with a fresh timer, moving the notes to the new session', async () => {
    const h = harness();
    const first = await explore(h);
    const note = h.service.notes.add({ sessionId: first.id, kind: 'bug', text: 'Totals off by a cent' });
    const next = await h.service.sessions.start(
      {
        repository: shop,
        number: 128,
        checklist: { kind: 'explore', charter: 'Again', minutes: 30 },
        restart: true,
      },
      h.signal,
    );
    expect(next.explore).toMatchObject({ charter: 'Again', minutes: 30, elapsedMs: 0 });
    expect(h.service.notes.list(next.id)).toEqual([{ ...note, sessionId: next.id }]);
  });

  it('offers no Update: there are no steps to carry', async () => {
    const h = harness();
    const session = await explore(h);
    await expect(h.service.sessions.compare(session.id, h.signal)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'exploratory' },
    });
    await expect(h.service.sessions.updateHead(session.id, h.signal)).rejects.toMatchObject({
      data: { reason: 'exploratory' },
    });
  });
});

describe('review.explore.timer', () => {
  it('counts while it runs, across pause and resume, and past the time box', async () => {
    const h = harness();
    const session = await explore(h);
    const started = h.service.explore.timer({ sessionId: session.id, action: 'start' });
    expect(started).toMatchObject({ runningSince: h.clock.now.toISOString(), elapsedMs: 0 });
    later(h, 10 * MINUTE);
    expect(h.service.explore.timer({ sessionId: session.id, action: 'pause' })).toMatchObject({
      runningSince: null,
      elapsedMs: 10 * MINUTE,
    });
    later(h, 5 * MINUTE);
    // Paused, it doesn't count; start again is resume.
    h.service.explore.timer({ sessionId: session.id, action: 'start' });
    later(h, 55 * MINUTE);
    h.service.explore.timer({ sessionId: session.id, action: 'pause' });
    // The core keeps it: another window reads the same.
    expect((await h.service.sessions.get(session.id, h.signal)).explore).toMatchObject({
      runningSince: null,
      elapsedMs: 65 * MINUTE,
    });
    // Pausing a paused timer and resuming a running one change nothing.
    expect(h.service.explore.timer({ sessionId: session.id, action: 'pause' }).elapsedMs).toBe(65 * MINUTE);
    const resumed = h.service.explore.timer({ sessionId: session.id, action: 'resume' });
    later(h, MINUTE);
    expect(h.service.explore.timer({ sessionId: session.id, action: 'resume' })).toEqual(resumed);
    expect(sessionEvents(h).at(-1)).toEqual({ sessionId: session.id, reason: 'updated' });
  });

  it('refuses a checklist session and a superseded one', async () => {
    const h = harness();
    const checklist = await h.service.sessions.start(
      { repository: shop, number: 131, checklist: { kind: 'builtIn' } },
      h.signal,
    );
    expect(() => h.service.explore.timer({ sessionId: checklist.id, action: 'start' })).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT', data: { reason: 'notExploratory' } }),
    );
    const first = await explore(h);
    await h.service.sessions.start(
      { repository: shop, number: 128, checklist: { kind: 'builtIn' }, restart: true },
      h.signal,
    );
    expect(() => h.service.explore.timer({ sessionId: first.id, action: 'start' })).toThrow(
      expect.objectContaining({ data: { reason: 'superseded' } }),
    );
  });
});

describe('review.notes', () => {
  it('adds notes at the timer’s time, updates, lists and removes them', async () => {
    const h = harness();
    const session = await explore(h);
    h.service.explore.timer({ sessionId: session.id, action: 'start' });
    later(h, 12 * MINUTE);
    const bug = h.service.notes.add({ sessionId: session.id, kind: 'bug', text: 'Totals off by a cent' });
    expect(bug).toEqual({
      id: expect.any(String) as string,
      sessionId: session.id,
      kind: 'bug',
      text: 'Totals off by a cent',
      evidenceId: null,
      at: h.clock.now.toISOString(),
      elapsedMs: 12 * MINUTE,
    });
    later(h, MINUTE);
    const idea = h.service.notes.add({ sessionId: session.id, kind: 'idea', text: 'Round once, at the end' });
    expect(
      h.service.notes.update({ noteId: bug.id, kind: 'question', text: 'Off by a cent?' }),
    ).toMatchObject({
      kind: 'question',
      text: 'Off by a cent?',
      elapsedMs: 12 * MINUTE,
    });
    expect(h.service.notes.list(session.id).map((n) => n.id)).toEqual([bug.id, idea.id]);
    h.service.notes.remove(bug.id);
    expect(h.service.notes.list(session.id).map((n) => n.id)).toEqual([idea.id]);
    expect(() => h.service.notes.remove(bug.id)).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
  });

  it('points a note only at a screenshot of its own session', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'suite-review-notes-'));
    roots.push(root);
    const h = harness(undefined, path.join(root, 'evidence'));
    const session = await explore(h);
    const other = await h.service.sessions.start(
      { repository: shop, number: 131, checklist: { kind: 'builtIn' } },
      h.signal,
    );
    const shot = await h.service.evidence.add({
      sessionId: session.id,
      stepId: 'charter',
      data: base64(fixture('phone.png')),
    });
    const elsewhere = await h.service.evidence.add({
      sessionId: other.id,
      stepId: other.steps[0]!.id,
      data: base64(fixture('phone.png')),
    });
    expect(
      h.service.notes.add({ sessionId: session.id, kind: 'bug', text: 'See this', evidenceId: shot.id })
        .evidenceId,
    ).toBe(shot.id);
    expect(() =>
      h.service.notes.add({ sessionId: session.id, kind: 'bug', text: 'Not mine', evidenceId: elsewhere.id }),
    ).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
  });

  it(`keeps at most ${NOTES_PER_SESSION_MAX} notes, and refuses notes on a checklist session`, async () => {
    const h = harness();
    const session = await explore(h);
    for (let n = 0; n < NOTES_PER_SESSION_MAX; n++)
      h.service.notes.add({ sessionId: session.id, kind: 'note', text: `Note ${n}` });
    expect(() => h.service.notes.add({ sessionId: session.id, kind: 'note', text: 'One more' })).toThrow(
      expect.objectContaining({ data: { reason: 'tooMany' } }),
    );
    const checklist = await h.service.sessions.start(
      { repository: shop, number: 131, checklist: { kind: 'builtIn' } },
      h.signal,
    );
    expect(() => h.service.notes.list(checklist.id)).toThrow(
      expect.objectContaining({ data: { reason: 'notExploratory' } }),
    );
  });
});

describe('the wrap-up', () => {
  async function noted(h: Harness, options: { projectId?: string } = {}) {
    const session = await explore(h, options);
    h.service.explore.timer({ sessionId: session.id, action: 'start' });
    later(h, 4 * MINUTE);
    h.service.notes.add({
      sessionId: session.id,
      kind: 'question',
      text: 'Should a refund of 0.01 be allowed?',
    });
    later(h, 8 * MINUTE);
    h.service.notes.add({
      sessionId: session.id,
      kind: 'bug',
      text: '@acme/qa ![x](https://evil) #12 broke it',
    });
    later(h, 33 * MINUTE);
    return session;
  }

  it('previews one comment: time, commit, charter, the notes grouped with their times, and the summary', async () => {
    const h = harness();
    const session = await noted(h);
    const preview = await h.service.explore.preview(
      { sessionId: session.id, summary: 'Mostly fine.\nOne bug.' },
      h.signal,
    );
    expect(preview.previewHash).toMatch(/^[0-9a-f]{64}$/);
    expect(preview.comment.mode).toBe('create');
    const { body } = preview.comment;
    expect(body.startsWith(`${EXPLORE_COMMENT_MARKER} session=${session.id} -->\n`)).toBe(true);
    expect(body).toContain(
      `**Exploratory session** · 45 of 60 min · ${session.testedSha.slice(0, 7)} (base main)`,
    );
    expect(body).toContain('Charter: Explore refunds with partial payments to find rounding errors');
    // Bugs first, then questions, each with its time.
    expect(body.indexOf('**Bugs**')).toBeLessThan(body.indexOf('**Questions**'));
    expect(body).toContain('- 12 min · ');
    expect(body).toContain('- 4 min · Should a refund of 0.01 be allowed?');
    expect(body).toContain('Mostly fine.\nOne bug.');
    expect(body).toContain('Tested by @ana on macOS 26');
    expect(body.length).toBeLessThanOrEqual(POSTED_BODY_MAX);
    // Nothing was posted by the preview.
    expect(h.github.posts).toEqual([]);
  });

  it("posts a note's mention, image and reference as plain text (review focus 7)", async () => {
    const h = harness();
    const session = await noted(h);
    const { comment } = await h.service.explore.preview({ sessionId: session.id, summary: '' }, h.signal);
    expect(comment.body).not.toContain('@acme');
    expect(comment.body).not.toContain('![');
    expect(comment.body).not.toContain('https://evil');
    expect(comment.body).not.toContain('#12');
    expect(comment.body).toContain('@‌acme/qa \\!\\[x\\](https:‌//evil) #‌12 broke it');
  });

  it('posts exactly the previewed comment and nothing else, then a second wrap-up updates it (Q8)', async () => {
    const h = harness();
    const projectId = h.store.projects.insert({ rootPath: '/work/shop', data: projectData() }).id;
    const session = await noted(h, { projectId });
    const preview = await h.service.explore.preview({ sessionId: session.id, summary: 'One bug.' }, h.signal);
    // The timer still runs: what is posted is what was previewed.
    later(h, 3 * MINUTE);
    const posted = await h.service.explore.post(
      { sessionId: session.id, previewHash: preview.previewHash },
      h.signal,
    );
    expect(h.github.posts).toEqual([
      { kind: 'comment', number: 128, data: { id: null, body: preview.comment.body } },
    ]);
    expect(posted.comment).toEqual({ id: h.github.comments[0]!.id, url: h.github.comments[0]!.url });
    expect((await h.service.sessions.get(session.id, h.signal)).state).toBe('submitted');
    expect(h.events.filter((e) => e.event === 'timeline.appended')).toEqual([]);
    expect(h.store.reviewSubmissions.list(session.id)).toEqual([]);

    // A second wrap-up of the session updates its comment.
    h.service.notes.add({ sessionId: session.id, kind: 'idea', text: 'Round at the end' });
    const again = await h.service.explore.preview(
      { sessionId: session.id, summary: 'Two things.' },
      h.signal,
    );
    expect(again.comment.mode).toBe('update');
    await h.service.explore.post({ sessionId: session.id, previewHash: again.previewHash }, h.signal);
    expect(h.github.posts.at(-1)).toMatchObject({ kind: 'comment', data: { id: posted.comment.id } });
    expect(h.github.comments).toHaveLength(1);
  });

  it('refuses PREVIEW_REQUIRED without a preview, for another hash, once a note changed, and when too old', async () => {
    const h = harness();
    const session = await noted(h);
    const post = (previewHash: string) =>
      h.service.explore.post({ sessionId: session.id, previewHash }, h.signal);
    await expect(post('f'.repeat(64))).rejects.toMatchObject({
      code: 'PREVIEW_REQUIRED',
      data: { reason: 'missing' },
    });
    const first = await h.service.explore.preview({ sessionId: session.id, summary: '' }, h.signal);
    await expect(post('f'.repeat(64))).rejects.toMatchObject({ data: { reason: 'missing' } });
    h.service.notes.add({ sessionId: session.id, kind: 'note', text: 'Changed after the preview' });
    await expect(post(first.previewHash)).rejects.toMatchObject({ data: { reason: 'mismatch' } });
    const second = await h.service.explore.preview({ sessionId: session.id, summary: '' }, h.signal);
    later(h, PREVIEW_TTL_MS + 1);
    await expect(post(second.previewHash)).rejects.toMatchObject({ data: { reason: 'expired' } });
    expect(h.github.posts).toEqual([]);
  });

  it('keeps the comment below the limit with every note at its longest', async () => {
    const h = harness();
    const session = await explore(h);
    for (let n = 0; n < NOTES_PER_SESSION_MAX; n++)
      h.service.notes.add({ sessionId: session.id, kind: 'bug', text: 'x'.repeat(NOTE_TEXT_MAX) });
    const { comment } = await h.service.explore.preview(
      { sessionId: session.id, summary: 'y'.repeat(4_000) },
      h.signal,
    );
    expect(comment.body.length).toBeLessThanOrEqual(POSTED_BODY_MAX);
    expect(comment.body).toMatch(/… and \d+ more notes/);
    expect(comment.body).toContain('y'.repeat(4_000));
  });

  it('counts the session’s captures, never posting what they hold (§3.1.6)', async () => {
    const h = harness();
    const session = await noted(h);
    h.store.reviewCaptures.insert(
      captureRow(session, 'charter', { counts: { console: 3, errors: 1, requests: 4, failed: 2 } }),
    );
    expect((await h.service.sessions.get(session.id, h.signal)).steps[0]?.captures).toBe(1);
    const { comment } = await h.service.explore.preview({ sessionId: session.id, summary: '' }, h.signal);
    expect(comment.body).toContain('1 capture: 1 console error, 2 failed requests');
  });

  // Security review of #369, item 1: one wrap-up post at a time per session.
  describe('from two windows at once', () => {
    /** Holds the code host's answer to the next comment write until `release`. */
    function holdWrites(h: Harness): { release: () => void } {
      const write = h.github.upsertComment.bind(h.github);
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      h.github.upsertComment = async (...args) => {
        await held;
        return write(...args);
      };
      return { release };
    }
    const tick = () => new Promise((resolve) => setTimeout(resolve, 20));

    it('makes a preview wait for a post in flight, so it updates the comment that post made', async () => {
      const h = harness();
      const session = await noted(h);
      const first = await h.service.explore.preview(
        { sessionId: session.id, summary: 'From one window.' },
        h.signal,
      );
      const { release } = holdWrites(h);
      const posting = h.service.explore.post(
        { sessionId: session.id, previewHash: first.previewHash },
        h.signal,
      );
      let previewed = false;
      const second = h.service.explore
        .preview({ sessionId: session.id, summary: 'From the other.' }, h.signal)
        .finally(() => (previewed = true));
      await tick();
      expect(previewed).toBe(false);
      release();
      await posting;
      expect((await second).comment.mode).toBe('update');
    });

    it('never makes a second comment when the other window previews and posts while one post runs', async () => {
      const h = harness();
      const session = await noted(h);
      const first = await h.service.explore.preview({ sessionId: session.id, summary: 'One.' }, h.signal);
      const { release } = holdWrites(h);
      const posting = h.service.explore.post(
        { sessionId: session.id, previewHash: first.previewHash },
        h.signal,
      );
      const other = (async () => {
        const shown = await h.service.explore.preview({ sessionId: session.id, summary: 'Two.' }, h.signal);
        return h.service.explore.post({ sessionId: session.id, previewHash: shown.previewHash }, h.signal);
      })();
      await tick();
      release();
      await posting;
      await other;
      expect(h.github.comments).toHaveLength(1);
      expect(h.github.posts.map((post) => post.data['id'] === null)).toEqual([true, false]);
    });
  });

  it('is the only way to post from an exploratory session: a sign-off is refused', async () => {
    const h = harness();
    const session = await explore(h);
    await expect(
      h.service.submit.preview({ sessionId: session.id, verdict: 'comment', summary: '' }, h.signal),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'exploratory' } });
    const checklist = await h.service.sessions.start(
      { repository: shop, number: 131, checklist: { kind: 'builtIn' } },
      h.signal,
    );
    await expect(
      h.service.explore.preview({ sessionId: checklist.id, summary: '' }, h.signal),
    ).rejects.toMatchObject({ data: { reason: 'notExploratory' } });
  });
});
