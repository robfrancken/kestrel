import {
  FINDING_ISSUE_TITLE_MAX,
  FINDING_REQUESTS_MAX,
  FINDINGS_PER_SESSION_MAX,
  PREVIEW_TTL_MS,
  repoSlug,
  suiteError,
  type CapturedRequest,
  type CoreMethods,
  type FindingPostWarning,
  type FindingPreview,
  type FindingTarget,
  type FindingTracking,
  type ReviewFinding,
  type ReviewFindingSummary,
  type ReviewSession,
} from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import { capturedRequest } from '#mock-core/runtime/capture';
import { sha256Hex } from '#mock-core/runtime/hash';
import { snapshotDiff } from '#mock-core/runtime/snapshots';
import type { MockState } from '#mock-core/runtime/state';
import { MOCK_DIFF_ID } from '#mock-core/fixtures/snapshots';
import { isGitLab, nextPostedId, pullUrl, shortSha } from './github';
import { liveSession, mockReview, session } from './sessions';

// Findings in the mock (capture and snapshot design §8.3, §14; WP 14.14a, 2.35.0): a step's screenshot and the review
// window's capture, the site's own records of the capture's requests when capture still holds them, and, while the
// session tracks database changes on a branch site, the seeded step diff. A post sends exactly what was previewed,
// bound to its hash; the posted text carries the tester's words made inert, and counts: never SQL, a log line, a body
// or a row value. The core writes the real Markdown (markdown.ts) in 14.14a. A finding titled fail-post… fails after
// its request went out, using up its preview, as the core's can.

interface MockFindings {
  findings: Map<string, ReviewFinding>;
  /** Per session: Track database changes, the steps whose snapshot was taken, and each one's snapshot job. */
  tracking: Map<string, Tracked>;
  /** Per finding: the latest preview's hash, what it was for, and when. */
  previews: Map<string, { hash: string; as: FindingTarget; at: number }>;
}

interface Tracked {
  on: boolean | null;
  started: Set<string>;
  jobs: Map<string, string>;
}

const stores = new WeakMap<MockState, MockFindings>();

function store(mock: MockState): MockFindings {
  let found = stores.get(mock);
  if (!found) {
    found = { findings: new Map(), tracking: new Map(), previews: new Map() };
    stores.set(mock, found);
  }
  return found;
}

/** The branch database's estimate the mock reports: small, so tracking is on by default. */
const ESTIMATE_BYTES = 12_000_000;

function tracked(mock: MockState, sessionId: string): Tracked {
  const state = store(mock).tracking.get(sessionId) ?? { on: null, started: new Set(), jobs: new Map() };
  store(mock).tracking.set(sessionId, state);
  return state;
}

/** A started step's snapshot, from its job (WP 14.14b): taken while it runs, ready once it is done, else failed. */
function snapshotOf(mock: MockState, state: Tracked, stepId: string): NonNullable<FindingTracking['step']> {
  const job = mock.jobs.list().find((each) => each.jobId === state.jobs.get(stepId));
  if (job?.status === 'running')
    return {
      stepId,
      state: 'snapshotting',
      progress: job.total ? Math.min(1, job.processed / job.total) : null,
      jobId: job.jobId,
    };
  return {
    stepId,
    state: job === undefined || job.status === 'ok' ? 'ready' : 'failed',
    progress: 1,
    jobId: null,
  };
}

function trackingOf(mock: MockState, s: ReviewSession): FindingTracking {
  const available = s.target.kind === 'site';
  const state = tracked(mock, s.id);
  const on = available && (state.on ?? true);
  const last = [...state.started].at(-1);
  return {
    sessionId: s.id,
    available,
    on,
    estimateBytes: available ? ESTIMATE_BYTES : null,
    step: on && last !== undefined ? snapshotOf(mock, state, last) : null,
  };
}

function finding(mock: MockState, findingId: string): ReviewFinding {
  const found = store(mock).findings.get(findingId);
  if (!found) throw suiteError('NOT_FOUND', 'That finding was removed');
  return found;
}

const newest = <T extends { stepId: string; createdAt: string }>(items: T[], stepId: string): T | undefined =>
  items
    .filter((item) => item.stepId === stepId)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .at(-1);

/** The records of the finding's own site (none without one), at most FINDING_REQUESTS_MAX; how many more there were. */
export function ownRecords(
  records: readonly CapturedRequest[],
  siteId: string | null,
): { requests: CapturedRequest[]; omitted: number } {
  const own = siteId === null ? [] : records.filter((record) => record.siteId === siteId);
  return {
    requests: own.slice(0, FINDING_REQUESTS_MAX),
    omitted: Math.max(0, own.length - FINDING_REQUESTS_MAX),
  };
}

/** The site's own records of the capture's requests, while capture still holds them. */
function recordsOf(mock: MockState, requestIds: readonly string[], siteId: string | null) {
  return ownRecords(
    requestIds.flatMap((requestId) => {
      try {
        return [capturedRequest(mock, requestId)];
      } catch {
        return [];
      }
    }),
    siteId,
  );
}

export function createFinding(
  mock: MockState,
  params: CoreMethods['review.findings.create']['params'],
): ReviewFinding {
  const s = liveSession(mock, params.sessionId);
  const step = s.steps.find((each) => each.id === params.stepId);
  if (!step) throw suiteError('NOT_FOUND', `Step ${params.stepId} isn't in this session`);
  const filed = [...store(mock).findings.values()].filter((f) => f.sessionId === s.id);
  if (filed.length >= FINDINGS_PER_SESSION_MAX)
    throw suiteError('INVALID_INPUT', `A session keeps at most ${FINDINGS_PER_SESSION_MAX} findings`, {
      data: { reason: 'tooMany' },
    });
  const review = mockReview(mock);
  const evidence = [...review.evidence.values()]
    .map((kept) => kept.evidence)
    .filter((e) => e.sessionId === s.id);
  const captures = [...review.captures.values()].filter((c) => c.sessionId === s.id);
  const screenshot =
    params.evidenceId === undefined
      ? newest(evidence, step.id)
      : evidence.find((e) => e.id === params.evidenceId);
  const capture =
    params.captureId === undefined
      ? newest(captures, step.id)
      : captures.find((c) => c.id === params.captureId);
  if (params.evidenceId !== undefined && !screenshot)
    throw suiteError('NOT_FOUND', 'That screenshot is gone');
  if (params.captureId !== undefined && !capture) throw suiteError('NOT_FOUND', 'That capture is gone');
  const tracking = trackingOf(mock, s);
  const state = tracked(mock, s.id);
  const began = state.started.has(step.id);
  const ready = began && snapshotOf(mock, state, step.id).state === 'ready';
  const siteId = s.target.kind === 'site' ? s.target.siteId : null;
  const { requests, omitted } = recordsOf(
    mock,
    (capture?.network ?? []).flatMap((request) => (request.requestId === null ? [] : [request.requestId])),
    siteId,
  );
  const created: ReviewFinding = {
    id: mock.id(),
    sessionId: s.id,
    stepId: step.id,
    sha: s.testedSha,
    title: params.title,
    description: params.description ?? '',
    url: capture?.url ?? (s.target.kind === 'url' ? s.target.url : null),
    evidenceId: screenshot?.id ?? null,
    captureId: capture?.id ?? null,
    siteId,
    requests,
    requestsOmitted: omitted,
    requestsInvalid: 0,
    diff: tracking.on && ready ? snapshotDiff(MOCK_DIFF_ID) : null,
    diffState: !tracking.available
      ? 'noDatabase'
      : !tracking.on || !began
        ? 'notTracked'
        : ready
          ? 'ready'
          : 'failed',
    posted: [],
    createdAt: mock.iso(),
  };
  store(mock).findings.set(created.id, created);
  mock.events.broadcast('review.findings.changed', {
    sessionId: s.id,
    findingId: created.id,
    reason: 'created',
  });
  return structuredClone(created);
}

function summaryOf(f: ReviewFinding): ReviewFindingSummary {
  const sum = (pick: (r: CapturedRequest) => number): number => f.requests.reduce((n, r) => n + pick(r), 0);
  const tables = f.diff?.tables ?? [];
  return {
    id: f.id,
    sessionId: f.sessionId,
    stepId: f.stepId,
    sha: f.sha,
    title: f.title,
    counts: {
      requests: f.requests.length,
      queries: sum((r) => r.queries.length),
      exceptions: sum((r) => r.exceptions.length),
      logs: sum((r) => r.logs.length),
      mail: sum((r) => r.mail.length),
      jobs: sum((r) => r.jobs.length),
      tables: tables.length,
      rows: tables.reduce((n, t) => n + t.inserted.length + t.updated.length + t.deleted.length, 0),
    },
    screenshot: f.evidenceId !== null,
    capture: f.captureId !== null,
    posted: structuredClone(f.posted),
    createdAt: f.createdAt,
  };
}

export function listFindings(mock: MockState, sessionId: string): ReviewFindingSummary[] {
  session(mock, sessionId);
  return [...store(mock).findings.values()].filter((f) => f.sessionId === sessionId).map(summaryOf);
}

export const getFinding = (mock: MockState, findingId: string): ReviewFinding =>
  structuredClone(finding(mock, findingId));

/** review.sessions.remove: a session's findings go with it. */
export function removeSessionFindings(mock: MockState, sessionId: string): void {
  for (const [id, f] of store(mock).findings)
    if (f.sessionId === sessionId) {
      store(mock).findings.delete(id);
      store(mock).previews.delete(id);
    }
  store(mock).tracking.delete(sessionId);
}

export function removeFinding(mock: MockState, findingId: string): void {
  const { sessionId } = finding(mock, findingId);
  store(mock).findings.delete(findingId);
  store(mock).previews.delete(findingId);
  mock.events.broadcast('review.findings.changed', { sessionId, findingId, reason: 'removed' });
}

/** The tester's words, inert: no mention, image, link, reference or HTML comes alive. */
const inert = (text: string): string =>
  text
    .replace(/[\\`*_[\]()!#<>|~]/g, (c) => `\\${c}`)
    .replace(/@/g, '@​')
    .replace(/\s+/g, ' ')
    .trim();

function bodyOf(f: ReviewFinding, s: ReviewSession): string {
  const summary = summaryOf(f);
  const { counts } = summary;
  const step = s.steps.find((each) => each.id === f.stepId)?.title ?? f.stepId;
  const evidence = [
    summary.screenshot ? 'a screenshot' : null,
    summary.capture ? 'the review window’s console and network' : null,
    counts.requests > 0
      ? `${counts.requests} requests (${counts.queries} queries, ${counts.exceptions} exceptions, ${counts.logs} log lines)`
      : null,
    f.diff ? `database: ${counts.tables} tables changed (${counts.rows} rows)` : null,
  ].filter((part) => part !== null);
  return [
    `<!-- suite:review-finding v1 finding=${f.id} -->`,
    `**Finding** · ${inert(step)} · ${shortSha(f.sha)}`,
    `**${inert(f.title)}**`,
    f.description === '' ? null : inert(f.description),
    evidence.length > 0 ? `Evidence: ${evidence.join(' · ')}` : null,
  ]
    .filter((line) => line !== null)
    .join('\n\n');
}

export async function previewFinding(
  mock: MockState,
  findingId: string,
  as: FindingTarget,
): Promise<FindingPreview> {
  const f = finding(mock, findingId);
  const s = session(mock, f.sessionId);
  const title = as === 'issue' ? f.title.slice(0, FINDING_ISSUE_TITLE_MAX) : null;
  const body = bodyOf(f, s);
  const warnings: FindingPostWarning[] = [
    ...(as === 'issue' ? (['issuesPermission'] as const) : []),
    ...(f.posted.length > 0 ? (['alreadyPosted'] as const) : []),
    ...(s.headSha !== f.sha ? (['headMoved'] as const) : []),
  ];
  const previewHash = await sha256Hex(JSON.stringify({ findingId, as, title, body }));
  store(mock).previews.set(findingId, { hash: previewHash, as, at: mock.now().getTime() });
  return { previewHash, as, title, body, warnings };
}

/** Posts exactly the previewed comment or issue: PREVIEW_REQUIRED (missing, expired, mismatch) as sign-offs refuse. */
export async function postFinding(
  mock: MockState,
  findingId: string,
  previewHash: string,
): Promise<CoreMethods['review.findings.post']['result']> {
  const f = finding(mock, findingId);
  const preview = store(mock).previews.get(findingId);
  if (!preview || preview.hash !== previewHash)
    throw suiteError('PREVIEW_REQUIRED', 'Preview the finding first', { data: { reason: 'missing' } });
  if (mock.now().getTime() - preview.at > PREVIEW_TTL_MS)
    throw suiteError('PREVIEW_REQUIRED', 'The preview is too old: preview it again', {
      data: { reason: 'expired' },
    });
  const again = await previewFinding(mock, findingId, preview.as);
  if (again.previewHash !== previewHash)
    throw suiteError('PREVIEW_REQUIRED', 'The finding changed since its preview', {
      data: { reason: 'mismatch' },
    });
  const s = session(mock, f.sessionId);
  // A finding titled fail-post…: the request goes out and no answer comes back, as the core's post can fail after
  // its request was sent; the preview is used up then, so the next press needs a new one (WP 14.14b).
  if (f.title.startsWith('fail-post')) {
    store(mock).previews.delete(findingId);
    throw suiteError('TIMEOUT', `${s.repository.host} didn’t answer in time after the post was sent`);
  }
  const id = nextPostedId(mock);
  const url =
    preview.as === 'comment'
      ? `${pullUrl(s.repository, s.number)}#${isGitLab(s.repository) ? 'note_' : 'issuecomment-'}${id}`
      : isGitLab(s.repository)
        ? `https://${s.repository.host}/${repoSlug(s.repository)}/-/issues/${id}`
        : `https://${s.repository.host}/${repoSlug(s.repository)}/issues/${id}`;
  f.posted.push({ as: preview.as, url, at: mock.iso() });
  store(mock).previews.delete(findingId);
  mock.events.broadcast('review.findings.changed', { sessionId: f.sessionId, findingId, reason: 'posted' });
  return { as: preview.as, url };
}

export const findingTracking = (mock: MockState, sessionId: string): FindingTracking =>
  trackingOf(mock, liveSession(mock, sessionId));

export function trackFindings(mock: MockState, sessionId: string, on: boolean): FindingTracking {
  const s = liveSession(mock, sessionId);
  if (on && s.target.kind !== 'site')
    throw suiteError('INVALID_INPUT', 'Only a branch site’s database in a local environment can be tracked', {
      data: { reason: 'notTrackable' },
    });
  tracked(mock, s.id).on = on;
  mock.events.broadcast('review.findings.changed', { sessionId: s.id, findingId: null, reason: 'tracking' });
  return trackingOf(mock, s);
}

/**
 * A step focused for the first time: the mock takes its snapshot as a job (WP 14.14b), whose progress the asking
 * window follows and may cancel; once more for the same step, nothing new.
 */
export function stepStarted(
  mock: MockState,
  sessionId: string,
  stepId: string,
  origin: OriginPort,
): FindingTracking {
  const s = liveSession(mock, sessionId);
  const step = s.steps.find((each) => each.id === stepId);
  if (!step) throw suiteError('NOT_FOUND', `Step ${stepId} isn't in this session`);
  const state = tracked(mock, s.id);
  if (trackingOf(mock, s).on && !state.started.has(stepId)) {
    state.started.add(stepId);
    const job = mock.jobs.start(origin, 'snapshot', {
      connectionId: '',
      title: `Snapshot of the branch database before “${step.title}”`,
      total: ESTIMATE_BYTES,
      unit: 'bytes',
      outputPath: null,
    });
    state.jobs.set(stepId, job.jobId);
  }
  return trackingOf(mock, s);
}
