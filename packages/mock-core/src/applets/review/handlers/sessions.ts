import { SESSIONS_LIST_MAX, suiteError } from '@suite/contracts';

import { requireAccount } from '#mock-core/runtime/accounts';
import { defineMockHandlers } from '#mock-core/runtime/define';
import { projectRecord } from '#mock-core/runtime/projects';
import { removeSessionFindings } from '../findings';
import { pull } from '../github';
import { compareSession, updateHead } from '../retest';
import {
  currentSession,
  liveSession,
  mockReview,
  newSession,
  sameRepo,
  session,
  summary,
  touch,
  withExtraSteps,
} from '../sessions';

// Test sessions (review design §3.3) in the mock.

export default defineMockHandlers({
  'review.sessions.list': ({ repository, state }, { mock }) =>
    [...mockReview(mock).sessions.keys()]
      .map((id) => session(mock, id))
      .filter((s) => state === undefined || s.state === state)
      .filter((s) => repository === undefined || sameRepo(s.repository, repository))
      .map(summary)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, SESSIONS_LIST_MAX),

  'review.sessions.get': ({ sessionId }, { mock }) => structuredClone(session(mock, sessionId)),

  'review.sessions.remove': ({ sessionId }, { mock }) => {
    session(mock, sessionId);
    const review = mockReview(mock);
    review.sessions.delete(sessionId);
    review.previews.delete(sessionId);
    review.withdrawals.delete(sessionId);
    // Review Phase 2 plan §3.4: a session's screenshots go with it.
    for (const [id, kept] of review.evidence)
      if (kept.evidence.sessionId === sessionId) review.evidence.delete(id);
    // Review Phase 3 plan §3.1.6 and §3.2.1: and its captures, notes and wrap-up.
    for (const [id, capture] of review.captures)
      if (capture.sessionId === sessionId) review.captures.delete(id);
    for (const [id, note] of review.notes) if (note.sessionId === sessionId) review.notes.delete(id);
    review.wrapUps.delete(sessionId);
    // WP 14.14a: and its findings.
    removeSessionFindings(mock, sessionId);
    mock.events.broadcast('review.sessions.changed', { sessionId, reason: 'removed' });
  },

  'review.sessions.start': (params, { mock }) => {
    const { login } = requireAccount(mock, params.repository.host);
    if (params.projectId !== undefined) projectRecord(mock, params.projectId);
    const current = currentSession(mock, params.repository, params.number);
    if (current && !params.restart) return structuredClone(session(mock, current.id));
    const p = pull(mock, params.repository, params.number);
    const started = newSession(mock, {
      repository: params.repository,
      number: params.number,
      checklist: params.checklist,
      login,
      projectId: params.projectId ?? null,
      environmentKey: params.environmentKey ?? null,
      ...(params.pullSteps === undefined ? {} : { pullSteps: params.pullSteps }),
      mode: params.mode ?? mock.settings['review.mode'],
    });
    if (current) {
      current.state = 'superseded';
      touch(mock, current, 'superseded');
      // Review Phase 2 plan §3.4: Start over keeps the screenshots, on the new session.
      for (const kept of mockReview(mock).evidence.values())
        if (kept.evidence.sessionId === current.id) kept.evidence.sessionId = started.id;
    }
    mockReview(mock).sessions.set(started.id, started);
    if (p.pushOnStart !== undefined) p.headSha = p.pushOnStart;
    touch(mock, started, 'created');
    return structuredClone(session(mock, started.id));
  },

  'review.sessions.update': ({ sessionId, patch }, { mock }) => {
    const s = liveSession(mock, sessionId);
    if (patch.target !== undefined) s.target = patch.target;
    if (patch.environment !== undefined) s.environment = { ...s.environment, ...patch.environment };
    if (patch.extraSteps !== undefined) s.steps = withExtraSteps(s, patch.extraSteps);
    touch(mock, s, 'updated');
    return structuredClone(s);
  },

  // Review Phase 2 plan §3.1: what changed since the tested commit, and Update.
  'review.sessions.compare': ({ sessionId }, { mock }) => compareSession(mock, sessionId),
  'review.sessions.updateHead': ({ sessionId }, { mock }) => {
    const { login } = requireAccount(mock, liveSession(mock, sessionId).repository.host);
    return structuredClone(session(mock, updateHead(mock, sessionId, login).id));
  },

  'review.sessions.setStep': ({ sessionId, stepId, result, note }, { mock }) => {
    const s = liveSession(mock, sessionId);
    const step = s.steps.find((candidate) => candidate.id === stepId);
    if (!step) throw suiteError('NOT_FOUND', `Step ${stepId} not found`);
    step.result = result;
    if (note !== undefined) step.note = note;
    // Review Phase 2 plan §3.1: set again, a carried or re-test step is tested at this commit now, as in the core.
    step.retest = false;
    step.previous = null;
    touch(mock, s, 'updated');
  },
});
