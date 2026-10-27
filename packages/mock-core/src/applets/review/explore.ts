import {
  EXPLORE_COMMENT_MARKER,
  NOTES_PER_SESSION_MAX,
  PREVIEW_TTL_MS,
  suiteError,
  type ExploreState,
  type NoteKind,
  type ReviewNote,
  type ReviewSession,
} from '@suite/contracts';

import { sha256Hex } from '#mock-core/runtime/hash';
import type { MockState } from '#mock-core/runtime/state';
import { mockGitHub, nextPostedId, pullKey, pullUrl, shortSha } from './github';
import { liveSession, mockReview, touch } from './sessions';

// Exploratory sessions in the mock (review Phase 3 plan §3.2.1): the timer, notes and the wrap-up comment, in memory.
// The wrap-up posts one comment (updated by a second wrap-up) and nothing else: no review, check, status or approval.
// The core writes the real, escaped Markdown (WP 14.17).

const KIND_HEADINGS: Record<NoteKind, string> = {
  bug: 'Bugs',
  question: 'Questions',
  idea: 'Ideas',
  note: 'Notes',
};

/** The session, which must be exploratory: INVALID_INPUT (notExploratory) for a checklist session. */
export function exploreSession(
  mock: MockState,
  sessionId: string,
): ReviewSession & { explore: ExploreState } {
  const s = liveSession(mock, sessionId);
  if (s.explore === null)
    throw suiteError('INVALID_INPUT', 'This session has a checklist, not a charter', {
      data: { reason: 'notExploratory' },
    });
  return s as ReviewSession & { explore: ExploreState };
}

/** How long the timer has run, now. */
function elapsed(mock: MockState, state: ExploreState): number {
  return (
    state.elapsedMs +
    (state.runningSince === null ? 0 : Math.max(mock.now().getTime() - Date.parse(state.runningSince), 0))
  );
}

export function timer(
  mock: MockState,
  sessionId: string,
  action: 'start' | 'pause' | 'resume',
): ExploreState {
  const s = exploreSession(mock, sessionId);
  const state = s.explore;
  if (action === 'pause') {
    state.elapsedMs = elapsed(mock, state);
    state.runningSince = null;
  } else if (state.runningSince === null) state.runningSince = mock.iso();
  touch(mock, s, 'updated');
  return { ...state };
}

const notesOf = (mock: MockState, sessionId: string): ReviewNote[] =>
  [...mockReview(mock).notes.values()].filter((note) => note.sessionId === sessionId);

export const listNotes = (mock: MockState, sessionId: string): ReviewNote[] =>
  notesOf(mock, exploreSession(mock, sessionId).id).map((note) => ({ ...note }));

export function addNote(
  mock: MockState,
  params: { sessionId: string; kind: NoteKind; text: string; evidenceId?: string | undefined },
): ReviewNote {
  const s = exploreSession(mock, params.sessionId);
  if (notesOf(mock, s.id).length >= NOTES_PER_SESSION_MAX)
    throw suiteError('INVALID_INPUT', `At most ${NOTES_PER_SESSION_MAX} notes per session`, {
      data: { reason: 'tooMany' },
    });
  const note: ReviewNote = {
    id: mock.id(),
    sessionId: s.id,
    kind: params.kind,
    text: params.text,
    evidenceId: params.evidenceId ?? null,
    at: mock.iso(),
    elapsedMs: elapsed(mock, s.explore),
  };
  mockReview(mock).notes.set(note.id, note);
  touch(mock, s, 'updated');
  return { ...note };
}

function note(mock: MockState, noteId: string): ReviewNote {
  const found = mockReview(mock).notes.get(noteId);
  if (!found) throw suiteError('NOT_FOUND', `Note ${noteId} not found`);
  exploreSession(mock, found.sessionId);
  return found;
}

export function updateNote(
  mock: MockState,
  params: { noteId: string; kind?: NoteKind | undefined; text?: string | undefined },
): ReviewNote {
  const found = note(mock, params.noteId);
  if (params.kind !== undefined) found.kind = params.kind;
  if (params.text !== undefined) found.text = params.text;
  return { ...found };
}

export function removeNote(mock: MockState, noteId: string): void {
  mockReview(mock).notes.delete(note(mock, noteId).id);
}

const minutes = (ms: number): number => Math.round(ms / 60_000);

function wrapUpBody(mock: MockState, s: ReviewSession & { explore: ExploreState }, summary: string): string {
  const notes = notesOf(mock, s.id);
  const sections = (Object.keys(KIND_HEADINGS) as NoteKind[])
    .map((kind) => {
      const items = notes.filter((n) => n.kind === kind);
      if (items.length === 0) return null;
      return [`**${KIND_HEADINGS[kind]}**`, ...items.map((n) => `- ${n.text.replace(/\s+/g, ' ')}`)].join(
        '\n',
      );
    })
    .filter((section) => section !== null);
  return [
    `${EXPLORE_COMMENT_MARKER} session=${s.id} -->`,
    `**Exploratory session** · ${minutes(elapsed(mock, s.explore))} of ${s.explore.minutes} min · ` +
      `${shortSha(s.testedSha)} (base ${s.baseRef})`,
    `Charter: ${s.explore.charter.replace(/\s+/g, ' ')}`,
    ...sections,
    summary,
  ]
    .filter(Boolean)
    .join('\n\n');
}

const commentKey = (s: ReviewSession): string => `${pullKey(s.repository, s.number)}:explore:${s.id}`;

export async function previewWrapUp(
  mock: MockState,
  sessionId: string,
  summary: string,
): Promise<{ previewHash: string; comment: { mode: 'create' | 'update'; body: string } }> {
  const s = exploreSession(mock, sessionId);
  const comment = {
    mode: mockGitHub(mock).comments.has(commentKey(s)) ? ('update' as const) : ('create' as const),
    body: wrapUpBody(mock, s, summary),
  };
  const previewHash = await sha256Hex(JSON.stringify({ testedSha: s.testedSha, comment }));
  mockReview(mock).wrapUps.set(s.id, { hash: previewHash, summary, at: mock.now().getTime() });
  return { previewHash, comment };
}

/** Posts exactly the previewed comment: PREVIEW_REQUIRED (missing, expired, mismatch) as sign-offs refuse. */
export async function postWrapUp(
  mock: MockState,
  sessionId: string,
  previewHash: string,
): Promise<{ comment: { id: string; url: string } }> {
  const s = exploreSession(mock, sessionId);
  const preview = mockReview(mock).wrapUps.get(s.id);
  if (!preview || preview.hash !== previewHash)
    throw suiteError('PREVIEW_REQUIRED', 'Preview the wrap-up first', { data: { reason: 'missing' } });
  if (mock.now().getTime() - preview.at > PREVIEW_TTL_MS)
    throw suiteError('PREVIEW_REQUIRED', 'The preview is too old: preview it again', {
      data: { reason: 'expired' },
    });
  const again = await previewWrapUp(mock, sessionId, preview.summary);
  if (again.previewHash !== previewHash)
    throw suiteError('PREVIEW_REQUIRED', 'The wrap-up changed since its preview', {
      data: { reason: 'mismatch' },
    });
  const github = mockGitHub(mock);
  const key = commentKey(s);
  const comment = github.comments.get(key) ?? { id: nextPostedId(mock), url: '' };
  comment.url = `${pullUrl(s.repository, s.number)}#note_${comment.id}`;
  github.comments.set(key, comment);
  s.state = 'submitted';
  touch(mock, s, 'submitted');
  return { comment: { ...comment } };
}
