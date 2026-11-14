import { z } from 'zod';

// Review Phase 3 plan §3.2.1 (WP 14.17): exploratory sessions for QA. A session started with a charter and a time box
// has no checklist steps but one, `charter`, which holds its screenshots and captures; the tester takes notes as they
// go, and a wrap-up posts one comment to the pull request after its preview. Never a review, a check, a status or an
// approval. The timer lives in the core, so two windows agree.

/** The time boxes a tester picks from, in minutes. */
export const EXPLORE_MINUTES = [15, 30, 45, 60, 90, 120] as const;
export type ExploreMinutes = (typeof EXPLORE_MINUTES)[number];
export const CHARTER_MAX = 2_000;
/** The one step of an exploratory session: its screenshots and captures belong to it. */
export const EXPLORE_STEP_ID = 'charter';

export interface ExploreState {
  charter: string;
  minutes: ExploreMinutes;
  runningSince: string | null; // ISO while the timer runs; null while it is paused or hasn't started
  elapsedMs: number; // counted before runningSince; past the time box it keeps counting
}

export const NOTE_KINDS = ['bug', 'question', 'idea', 'note'] as const;
export type NoteKind = (typeof NOTE_KINDS)[number];
export const NOTES_PER_SESSION_MAX = 200;

/**
 * `data.reason` of INVALID_INPUT: a timer, note or wrap-up on a checklist session; on a superseded session; past
 * NOTES_PER_SESSION_MAX notes; and review.submit.preview on an exploratory session, which posts a wrap-up instead.
 */
export const EXPLORE_REFUSALS = ['notExploratory', 'superseded', 'tooMany', 'exploratory'] as const;
export const NOTE_TEXT_MAX = 4_000;

/** A note taken during an exploratory session; `elapsedMs` is the timer's when it was taken. */
export interface ReviewNote {
  id: string;
  sessionId: string;
  kind: NoteKind;
  text: string;
  evidenceId: string | null; // a screenshot it points at
  at: string;
  elapsedMs: number;
}

/**
 * The start of the hidden marker (`<!-- suite:review-explore v1 session=<id> -->`) that, with the signed-in login,
 * finds a session's wrap-up comment, so a second wrap-up updates it.
 */
export const EXPLORE_COMMENT_MARKER = '<!-- suite:review-explore v1';

export const ExploreMinutesSchema = z.literal(EXPLORE_MINUTES);
export const CharterSchema = z.string().trim().min(1).max(CHARTER_MAX);
export const NoteKindSchema = z.enum(NOTE_KINDS);
export const NoteTextSchema = z.string().trim().min(1).max(NOTE_TEXT_MAX);

const elapsed = z.number().int().nonnegative();

export const ExploreStateSchema = z.object({
  charter: CharterSchema,
  minutes: ExploreMinutesSchema,
  runningSince: z.string().max(64).nullable(),
  elapsedMs: elapsed,
});

export const ReviewNoteSchema = z.object({
  id: z.string().min(1).max(256),
  sessionId: z.string().min(1).max(256),
  kind: NoteKindSchema,
  text: NoteTextSchema,
  evidenceId: z.string().min(1).max(256).nullable(),
  at: z.string(),
  elapsedMs: elapsed,
});
