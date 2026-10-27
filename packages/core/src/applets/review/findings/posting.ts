import {
  FINDING_POSTS_MAX,
  suiteError,
  type FindingPostWarning,
  type FindingPreview,
  type FindingTarget,
} from '@suite/contracts';

import { sha256 } from '#core/files/hash-cache';
import type { AppStore, ReviewFindingRow } from '#core/store/types';
import { requireHost, type ReviewDeps } from '../deps';
import { createPreviews, type Previewed } from '../previews';
import { findingIssueTitle, findingText } from './text';

// WP 14.14a: a finding posts as a comment on the pull request or an issue in its repository only after
// review.findings.preview. The post names the preview's hash, which lasts PREVIEW_TTL_MS and is taken before anything
// is awaited; the text is composed again and must hash the same (as a sign-off), and a post that fails before its
// request goes out puts the preview back: once the request is sent, a timeout or an odd answer may follow an issue or a
// comment that was made, so the next press needs a new preview (security review of #393). An issue needs the
// repository's issues on and, for an App sign-in, the installation's Issues: write: the preview warns, and the post is
// REMOTE_FORBIDDEN `permission` without them.

export interface PostingDeps extends Pick<ReviewDeps, 'accounts' | 'hosting'> {
  store: Pick<AppStore, 'reviewFindings' | 'reviewSessions' | 'reviewCaptures'>;
  emit(change: { sessionId: string; findingId: string; reason: 'posted' }): void;
  now(): Date;
}

export interface Posting {
  preview(findingId: string, as: FindingTarget, signal: AbortSignal): Promise<FindingPreview>;
  post(
    findingId: string,
    previewHash: string,
    signal: AbortSignal,
  ): Promise<{ as: FindingTarget; url: string }>;
}

interface Preview extends Previewed {
  as: FindingTarget;
}

/** INVALID_INPUT `tooMany`: past the findings a session keeps, or the posts a finding makes. */
export const refused = (reason: 'tooMany', message: string) =>
  suiteError('INVALID_INPUT', message, { data: { reason } });

const forbidden = (message: string) =>
  suiteError('REMOTE_FORBIDDEN', message, { data: { reason: 'permission' } });

export function createPosting(deps: PostingDeps, find: (findingId: string) => ReviewFindingRow): Posting {
  const { store } = deps;
  const previews = createPreviews<Preview>(() => deps.now());

  /** What a post would send now, and its hash. */
  async function compose(found: ReviewFindingRow, as: FindingTarget, signal: AbortSignal) {
    const row = store.reviewSessions.get(found.sessionId);
    if (!row) throw suiteError('NOT_FOUND', 'That finding’s session was not found');
    if (found.posted.length >= FINDING_POSTS_MAX)
      throw refused('tooMany', `A finding is posted at most ${FINDING_POSTS_MAX} times`);
    const { account, api } = requireHost(deps, row.repository.host);
    const capture = found.captureId === null ? null : store.reviewCaptures.get(found.captureId);
    const body = findingText({
      finding: found,
      step: row.steps.find((step) => step.id === found.stepId)?.title ?? found.stepId,
      capture: capture ? { errors: capture.counts.errors, failed: capture.counts.failed } : null,
    });
    const title = as === 'issue' ? findingIssueTitle(found.title) : null;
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
      let sent = false;
      try {
        const { row, account, api, access, title, body, hash } = await compose(found, preview.as, signal);
        if (hash !== preview.hash)
          throw suiteError('PREVIEW_REQUIRED', 'The finding changed since its preview', {
            data: { reason: 'mismatch' },
          });
        if (preview.as === 'issue') {
          if (access?.enabled === false)
            throw forbidden(`Issues are turned off in ${row.repository.owner}/${row.repository.name}`);
          if (access?.permitted === false)
            throw forbidden('The App’s installation doesn’t grant Issues: read and write yet');
        }
        sent = true;
        url =
          preview.as === 'issue'
            ? (await api.createIssue(account.id, row.repository, { title: title!, body }, signal)).url
            : (await api.upsertComment(account.id, row.repository, row.number, { id: null, body }, signal))
                .url;
      } catch (error) {
        if (!sent) previews.restore(found.id, preview);
        throw error;
      }
      store.reviewFindings.addPost(found.id, { as: preview.as, url, at: deps.now().toISOString() });
      deps.emit({ sessionId: found.sessionId, findingId: found.id, reason: 'posted' });
      return { as: preview.as, url };
    },
  };
}
