import { EXPLORE_STEP_ID, suiteError, type ExploreState } from '@suite/contracts';

import { sha256 } from '#core/files/hash-cache';
import type { ReviewSessionRow } from '#core/store/types';
import { requireHost, type ReviewDeps } from './deps';
import { captureCounts, exploreMarker, wrapUpText } from './markdown';
import { createPreviews, type Previewed } from './previews';
import type { Sessions } from './sessions';

// Review Phase 3 plan §3.2.1 (PR 9, REVIEW-19): an exploratory session's timer and wrap-up. The core keeps the timer,
// so two windows agree; nothing happens by itself at the time box. The wrap-up is one comment, previewed first and
// posted exactly as previewed (its hash binds the text, the comment it updates, and the time it states), and nothing
// else (Q8): no review, check run, status, approval or timeline entry. A second wrap-up updates the session's comment,
// found by its marker and the signed-in login as the summary comment is. Posts of a session run one at a time, and a
// preview waits for one in flight, so two windows never make two comments.

export interface Explore {
  timer(params: { sessionId: string; action: 'start' | 'pause' | 'resume' }): ExploreState;
  preview(
    params: { sessionId: string; summary: string },
    signal: AbortSignal,
  ): Promise<{ previewHash: string; comment: { mode: 'create' | 'update'; body: string } }>;
  post(
    params: { sessionId: string; previewHash: string },
    signal: AbortSignal,
  ): Promise<{ comment: { id: string; url: string } }>;
}

type Exploring = ReviewSessionRow & { explore: ExploreState };

/** The session, live and exploratory: INVALID_INPUT ('notExploratory') for a checklist session. */
export function exploring(sessions: Pick<Sessions, 'live'>, sessionId: string): Exploring {
  const row = sessions.live(sessionId);
  if (row.explore === null)
    throw suiteError('INVALID_INPUT', 'This session has a checklist, not a charter', {
      data: { reason: 'notExploratory' },
    });
  return row as Exploring;
}

/** How long the timer has run at `now`: what it counted before, and since it last started. */
export const elapsedAt = (state: ExploreState, now: Date): number =>
  state.elapsedMs +
  (state.runningSince === null ? 0 : Math.max(now.getTime() - Date.parse(state.runningSince), 0));

interface Preview extends Previewed {
  summary: string;
  /** The time the preview stated: the timer runs on, and posting says what was previewed. */
  elapsedMs: number;
}

export function createExplore(deps: ReviewDeps, sessions: Sessions): Explore {
  const previews = createPreviews<Preview>(deps.now);
  /**
   * Each session's wrap-up post while it runs (security review of #369): a preview or a post from another window waits
   * for it, so it finds the comment that post made instead of making a second one.
   */
  const posting = new Map<string, Promise<unknown>>();
  const afterPost = (sessionId: string): Promise<unknown> =>
    posting.get(sessionId)?.catch(() => undefined) ?? Promise.resolve();

  /** The wrap-up as the code host has things now: whether the session's comment exists, and the text. */
  async function compose(row: Exploring, summary: string, elapsedMs: number, signal: AbortSignal) {
    const { account, api } = requireHost(deps, row.repository.host);
    const existing = await api.findMarkedComment(
      account.id,
      row.repository,
      row.number,
      exploreMarker(row.id),
      account.login,
      signal,
    );
    const body = wrapUpText({
      session: { ...sessions.view(row), explore: row.explore },
      notes: deps.store.reviewNotes.list(row.id),
      login: account.login,
      summary,
      elapsedMs,
      captures: captureCounts(deps.store.reviewCaptures.summaries(row.id)).get(EXPLORE_STEP_ID),
    });
    const mode = existing ? ('update' as const) : ('create' as const);
    const hash = sha256(
      Buffer.from(JSON.stringify({ testedSha: row.testedSha, comment: { mode, body } }), 'utf8'),
    );
    return { account, api, existing, comment: { mode, body }, hash };
  }

  /** Posts the previewed wrap-up, once any post before it is done. */
  async function postNow(
    sessionId: string,
    previewHash: string,
    signal: AbortSignal,
  ): Promise<{ comment: { id: string; url: string } }> {
    const row = exploring(sessions, sessionId);
    const preview = previews.take(row.id, previewHash, 'wrap-up');
    let posted: { id: string; url: string };
    try {
      const { account, api, existing, comment, hash } = await compose(
        row,
        preview.summary,
        preview.elapsedMs,
        signal,
      );
      if (hash !== preview.hash)
        throw suiteError('PREVIEW_REQUIRED', 'The wrap-up changed since its preview', {
          data: { reason: 'mismatch' },
        });
      posted = await api.upsertComment(
        account.id,
        row.repository,
        row.number,
        { id: existing?.id ?? null, body: comment.body },
        signal,
      );
    } catch (error) {
      previews.restore(row.id, preview);
      throw error;
    }
    // Read again: the session may have been started over while the code host answered; it stays superseded then.
    const current = deps.store.reviewSessions.get(row.id) ?? row;
    sessions.changed(current, current.state === 'superseded' ? {} : { state: 'submitted' }, 'submitted');
    return { comment: posted };
  }

  return {
    timer({ sessionId, action }) {
      const row = exploring(sessions, sessionId);
      const state = row.explore;
      const now = deps.now();
      const next: ExploreState | null =
        action === 'pause'
          ? state.runningSince === null
            ? null
            : { ...state, elapsedMs: elapsedAt(state, now), runningSince: null }
          : state.runningSince === null
            ? { ...state, runningSince: now.toISOString() }
            : null;
      if (next === null) return { ...state };
      sessions.changed(row, { explore: next }, 'updated');
      return next;
    },

    async preview({ sessionId, summary }, signal) {
      await afterPost(exploring(sessions, sessionId).id);
      const row = exploring(sessions, sessionId);
      const elapsedMs = elapsedAt(row.explore, deps.now());
      const { comment, hash } = await compose(row, summary, elapsedMs, signal);
      previews.put(row.id, { hash, summary, elapsedMs, at: deps.now().getTime() });
      return { previewHash: hash, comment };
    },

    async post({ sessionId, previewHash }, signal) {
      const id = exploring(sessions, sessionId).id;
      // Claimed before anything is awaited, so posts of the session run one after another.
      const before = afterPost(id);
      const run = before.then(() => postNow(sessionId, previewHash, signal));
      posting.set(id, run);
      try {
        return await run;
      } finally {
        if (posting.get(id) === run) posting.delete(id);
      }
    },
  };
}
