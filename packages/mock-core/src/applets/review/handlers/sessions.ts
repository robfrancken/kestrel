import { SESSIONS_LIST_MAX, suiteError } from '@suite/contracts';

import { requireAccount } from '#mock-core/runtime/accounts';
import { defineMockHandlers } from '#mock-core/runtime/define';
import { projectRecord } from '#mock-core/runtime/projects';
import { pull } from '../github';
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
    mockReview(mock).sessions.delete(sessionId);
    mockReview(mock).previews.delete(sessionId);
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
    });
    if (current) {
      current.state = 'superseded';
      touch(mock, current, 'superseded');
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

  'review.sessions.setStep': ({ sessionId, stepId, result, note }, { mock }) => {
    const s = liveSession(mock, sessionId);
    const step = s.steps.find((candidate) => candidate.id === stepId);
    if (!step) throw suiteError('NOT_FOUND', `Step ${stepId} not found`);
    step.result = result;
    if (note !== undefined) step.note = note;
    touch(mock, s, 'updated');
  },
});
