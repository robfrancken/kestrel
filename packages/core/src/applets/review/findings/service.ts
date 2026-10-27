import {
  BrowserUrlSchema,
  FINDING_POSTS_MAX,
  FINDINGS_PER_SESSION_MAX,
  suiteError,
  type FindingPostWarning,
  type FindingPreview,
  type FindingTarget,
  type FindingTracking,
  type ReviewFinding,
  type ReviewFindingSummary,
} from '@suite/contracts';

import type { CaptureApi } from '#core/capture/api';
import { sha256 } from '#core/files/hash-cache';
import type { OriginPort } from '#core/services';
import type { AppStore, ReviewFindingRow, ReviewSessionRow } from '#core/store/types';
import { requireHost, type ReviewDeps } from '../deps';
import { checkStorage } from '../evidence/store';
import { createPreviews, type Previewed } from '../previews';
import { copyRecords, fitBytes, type CopiedRecords } from './records';
import { findingCounts, findingText } from './text';
import { createTracking, type TrackingDeps } from './tracking';

// Findings with server-side evidence (capture and snapshot design §8.3, §14, §16.3; review design 14.14; WP 14.14a,
// REVIEW-26). A finding is filed from one step of a live session: the step's screenshot and the review window's
// capture (the given ones, else the step's newest), its own copy of the site's records of the step's requests
// (records.ts) and of its database diff (tracking.ts), under the session's evidence retention and its 2 GiB. It goes
// with its session, moves with it, and loses its screenshot's or capture's id when that goes (the store's).
//
// It posts as a comment on the pull request or an issue in its repository only after review.findings.preview: the post
// names the preview's hash, lasting PREVIEW_TTL_MS, and the text is composed again and must hash the same (as a
// sign-off). The text carries counts and the tester's words made inert (text.ts). An issue needs the repository's
// issues on and, for an App sign-in, the installation's Issues: write: the preview warns, and the post is
// REMOTE_FORBIDDEN `permission` without them.

export type FindingChange = {
  sessionId: string;
  findingId: string | null;
  reason: 'created' | 'removed' | 'posted' | 'tracking';
};

export interface FindingsDeps
  extends Pick<ReviewDeps, 'accounts' | 'hosting'>, Omit<TrackingDeps, 'store' | 'changed'> {
  store: Pick<
    AppStore,
    'reviewFindings' | 'reviewEvidence' | 'reviewCaptures' | 'reviewSessions' | 'sites' | 'connections'
  >;
  /** A live session's row: NOT_FOUND for an unknown one, INVALID_INPUT `superseded` once it was started over. */
  session(sessionId: string): ReviewSessionRow;
  capture: Pick<CaptureApi, 'forFinding'>;
  /** review.findings.changed. */
  emit(change: FindingChange): void;
  newId(): string;
}

export interface FindingCreate {
  sessionId: string;
  stepId: string;
  title: string;
  description?: string;
  evidenceId?: string;
  captureId?: string;
}

export interface Findings {
  create(params: FindingCreate, origin: OriginPort, signal: AbortSignal): Promise<ReviewFinding>;
  list(sessionId: string): ReviewFindingSummary[];
  get(findingId: string): ReviewFinding;
  remove(findingId: string): void;
  preview(findingId: string, as: FindingTarget, signal: AbortSignal): Promise<FindingPreview>;
  post(
    findingId: string,
    previewHash: string,
    signal: AbortSignal,
  ): Promise<{ as: FindingTarget; url: string }>;
  tracking(sessionId: string, origin: OriginPort, signal: AbortSignal): Promise<FindingTracking>;
  track(sessionId: string, on: boolean, origin: OriginPort, signal: AbortSignal): Promise<FindingTracking>;
  stepStarted(
    sessionId: string,
    stepId: string,
    origin: OriginPort,
    signal: AbortSignal,
  ): Promise<FindingTracking>;
}

interface Preview extends Previewed {
  as: FindingTarget;
}

const toFinding = (row: ReviewFindingRow): ReviewFinding => ({
  id: row.id,
  sessionId: row.sessionId,
  stepId: row.stepId,
  sha: row.sha,
  title: row.title,
  description: row.description,
  url: row.url,
  evidenceId: row.evidenceId,
  captureId: row.captureId,
  siteId: row.siteId,
  requests: row.requests,
  requestsOmitted: row.requestsOmitted,
  requestsInvalid: row.requestsInvalid,
  diff: row.diff,
  diffState: row.diffState,
  posted: row.posted,
  createdAt: row.createdAt,
});

const summaryOf = (row: ReviewFindingRow): ReviewFindingSummary => ({
  id: row.id,
  sessionId: row.sessionId,
  stepId: row.stepId,
  sha: row.sha,
  title: row.title,
  counts: findingCounts(row),
  screenshot: row.evidenceId !== null,
  capture: row.captureId !== null,
  posted: row.posted.map((post) => ({ ...post })),
  createdAt: row.createdAt,
});

const newestOf = <T extends { stepId: string; createdAt: string }>(items: readonly T[], stepId: string) =>
  items.filter((item) => item.stepId === stepId).at(-1);

const refused = (reason: 'tooMany', message: string) =>
  suiteError('INVALID_INPUT', message, { data: { reason } });

export function createFindings(deps: FindingsDeps): Findings {
  const { store } = deps;
  const previews = createPreviews<Preview>(deps.now);
  const tracking = createTracking({
    ...deps,
    changed: (sessionId) => deps.emit({ sessionId, findingId: null, reason: 'tracking' }),
  });

  const find = (findingId: string): ReviewFindingRow => {
    const found = store.reviewFindings.get(findingId);
    if (!found) throw suiteError('NOT_FOUND', 'That finding was not found');
    return found;
  };
  const requireRoom = (sessionId: string): void => {
    if (store.reviewFindings.count(sessionId) >= FINDINGS_PER_SESSION_MAX)
      throw refused('tooMany', `A session keeps at most ${FINDINGS_PER_SESSION_MAX} findings`);
  };
  const requireStep = (row: ReviewSessionRow, stepId: string) => {
    const step = row.steps.find((each) => each.id === stepId);
    if (!step) throw suiteError('NOT_FOUND', `Step ${stepId} isn't in this session`);
    return step;
  };

  /** The site's records of the step's requests: those the capture names, else the step's time window. */
  async function records(
    row: ReviewSessionRow,
    stepId: string,
    requestIds: readonly string[],
    signal: AbortSignal,
  ): Promise<CopiedRecords> {
    const none = { requests: [], omitted: 0, invalid: 0 };
    const siteId = row.target.kind === 'site' ? row.target.siteId : null;
    if (siteId === null) return none;
    const since = tracking.focusedAt(row.id, stepId);
    const query =
      requestIds.length > 0
        ? { siteId, requestIds: [...requestIds] }
        : since === null
          ? null
          : { siteId, since, until: deps.now().toISOString() };
    if (query === null) return none;
    try {
      return await copyRecords(deps.capture, query, signal);
    } catch (error) {
      signal.throwIfAborted();
      // The site or its capture is gone: the finding is filed without its records.
      deps.logger.warn('Copying a step’s records for a finding failed', {
        code: (error as { code?: unknown } | null)?.code,
      });
      return none;
    }
  }

  /** What a post would send now, and its hash. */
  async function compose(found: ReviewFindingRow, as: FindingTarget, signal: AbortSignal) {
    const row = store.reviewSessions.get(found.sessionId);
    if (!row) throw suiteError('NOT_FOUND', 'That finding’s session was not found');
    if (found.posted.length >= FINDING_POSTS_MAX)
      throw refused('tooMany', `A finding is posted at most ${FINDING_POSTS_MAX} times`);
    const { account, api } = requireHost(deps, row.repository.host);
    const capture = found.captureId === null ? null : store.reviewCaptures.get(found.captureId);
    const body = findingText({
      finding: toFinding(found),
      step: row.steps.find((step) => step.id === found.stepId)?.title ?? found.stepId,
      capture: capture ? { errors: capture.counts.errors, failed: capture.counts.failed } : null,
    });
    const title = as === 'issue' ? found.title : null;
    const access = as === 'issue' ? await api.issueAccess(account.id, row.repository, signal) : null;
    const warnings: FindingPostWarning[] = [];
    if (access?.permitted === false) warnings.push('issuesPermission');
    if (access?.enabled === false) warnings.push('issuesDisabled');
    if (found.posted.length > 0) warnings.push('alreadyPosted');
    if (row.headSha !== found.sha) warnings.push('headMoved');
    const hash = sha256(Buffer.from(JSON.stringify({ findingId: found.id, as, title, body }), 'utf8'));
    return { row, account, api, title, body, access, warnings, hash };
  }

  return {
    async create(params, origin, signal) {
      const row = deps.session(params.sessionId);
      const step = requireStep(row, params.stepId);
      requireRoom(row.id);
      const screenshot =
        params.evidenceId === undefined
          ? newestOf(store.reviewEvidence.list(row.id), step.id)
          : store.reviewEvidence.list(row.id).find((each) => each.id === params.evidenceId);
      if (params.evidenceId !== undefined && !screenshot)
        throw suiteError('NOT_FOUND', 'That screenshot is gone');
      const captured =
        params.captureId === undefined
          ? newestOf(store.reviewCaptures.summaries(row.id), step.id)
          : store.reviewCaptures.summaries(row.id).find((each) => each.id === params.captureId);
      if (params.captureId !== undefined && !captured) throw suiteError('NOT_FOUND', 'That capture is gone');
      const capture = captured ? store.reviewCaptures.get(captured.id) : null;
      const requestIds = [
        ...new Set(
          capture?.network.flatMap((request) => (request.requestId === null ? [] : [request.requestId])),
        ),
      ];

      const copied = await records(row, step.id, requestIds, signal);
      const { diff, diffState } = await tracking.stepDiff(row, step.id, origin, signal);
      const { finding, bytes } = fitBytes({
        id: deps.newId(),
        sessionId: row.id,
        stepId: step.id,
        sha: row.testedSha,
        title: params.title,
        description: params.description ?? '',
        url: capture && BrowserUrlSchema.safeParse(capture.url).success ? capture.url : null,
        evidenceId: screenshot?.id ?? null,
        captureId: capture?.id ?? null,
        siteId: row.target.kind === 'site' ? row.target.siteId : null,
        requests: copied.requests,
        requestsOmitted: copied.omitted,
        requestsInvalid: copied.invalid,
        diff,
        diffState,
        posted: [],
        createdAt: deps.now().toISOString(),
      });
      // Read again: the session, its findings and the evidence total may have changed while capture and the diff ran.
      const current = deps.session(row.id);
      requireRoom(current.id);
      checkStorage(store, bytes);
      const kept: ReviewFindingRow = {
        ...finding,
        sessionId: current.id,
        evidenceId:
          finding.evidenceId !== null && store.reviewEvidence.get(finding.evidenceId)
            ? finding.evidenceId
            : null,
        captureId:
          finding.captureId !== null && store.reviewCaptures.get(finding.captureId)
            ? finding.captureId
            : null,
        bytes,
      };
      store.reviewFindings.insert(kept);
      deps.emit({ sessionId: current.id, findingId: kept.id, reason: 'created' });
      return toFinding(kept);
    },

    list(sessionId) {
      if (!store.reviewSessions.get(sessionId))
        throw suiteError('NOT_FOUND', `Session ${sessionId} not found`);
      return store.reviewFindings.list(sessionId).map(summaryOf);
    },

    get: (findingId) => toFinding(find(findingId)),

    remove(findingId) {
      const found = find(findingId);
      store.reviewFindings.remove(found.id);
      deps.emit({ sessionId: found.sessionId, findingId: found.id, reason: 'removed' });
    },

    async preview(findingId, as, signal) {
      const { title, body, warnings, hash } = await compose(find(findingId), as, signal);
      previews.put(findingId, { hash, as, at: deps.now().getTime() });
      return { previewHash: hash, as, title, body, warnings };
    },

    async post(findingId, previewHash, signal) {
      const found = find(findingId);
      // Taken before anything is awaited, so a second press can't post it again.
      const preview = previews.take(found.id, previewHash, 'finding');
      let url: string;
      try {
        const composed = await compose(found, preview.as, signal);
        if (composed.hash !== preview.hash)
          throw suiteError('PREVIEW_REQUIRED', 'The finding changed since its preview', {
            data: { reason: 'mismatch' },
          });
        const { row, account, api, access, title, body } = composed;
        if (preview.as === 'issue') {
          if (access?.enabled === false)
            throw suiteError(
              'REMOTE_FORBIDDEN',
              `Issues are turned off in ${row.repository.owner}/${row.repository.name}`,
              {
                data: { reason: 'permission' },
              },
            );
          if (access?.permitted === false)
            throw suiteError(
              'REMOTE_FORBIDDEN',
              'The App’s installation doesn’t grant Issues: read and write yet',
              {
                data: { reason: 'permission' },
              },
            );
          url = (await api.createIssue(account.id, row.repository, { title: title!, body }, signal)).url;
        } else
          url = (await api.upsertComment(account.id, row.repository, row.number, { id: null, body }, signal))
            .url;
      } catch (error) {
        previews.restore(found.id, preview);
        throw error;
      }
      store.reviewFindings.addPost(found.id, { as: preview.as, url, at: deps.now().toISOString() });
      deps.emit({ sessionId: found.sessionId, findingId: found.id, reason: 'posted' });
      return { as: preview.as, url };
    },

    tracking: (sessionId, origin, signal) => tracking.state(deps.session(sessionId), origin, signal),
    track: (sessionId, on, origin, signal) => tracking.track(deps.session(sessionId), on, origin, signal),
    async stepStarted(sessionId, stepId, origin, signal) {
      const row = deps.session(sessionId);
      requireStep(row, stepId);
      return tracking.stepStarted(row, stepId, origin, signal);
    },
  };
}
