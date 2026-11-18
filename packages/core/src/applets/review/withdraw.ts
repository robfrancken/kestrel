import { brand } from '@suite/brand';
import {
  PREVIEW_TTL_MS,
  suiteError,
  type Account,
  type WithdrawPreview,
  type WithdrawRecord,
} from '@suite/contracts';

import { sha256 } from '#core/files/hash-cache';
import { requireAccount, requireHost, sameLogin, type ReviewDeps } from './deps';
import { signsWithCheckRuns } from './hosting/api';
import { inline, quiet, shortSha } from './markdown';
import { pullSubmissions, type Sessions } from './sessions';

// Review Phase 2 plan §3.2: withdrawing the QA check after a retarget. A check run belongs to a commit, so a sign-off
// for a weaker base still passes once the pull request targets main. The tester can post one `failure` record (never
// `neutral`, which a required check accepts) on the head their Approve was posted on, after its own preview: no review
// and no comment, so it isn't a sign-off and goes on no timeline. GitHub shows the newest check run of a name, so it
// replaces the success. Never automatic: only this preview-then-post, on the tester's press.

const TITLE = 'Base changed: test again';

export interface Withdraw {
  preview(sessionId: string, signal: AbortSignal): Promise<WithdrawPreview>;
  post(params: { sessionId: string; previewHash: string }, signal: AbortSignal): Promise<WithdrawRecord>;
}

const hashOf = (found: Omit<WithdrawPreview, 'previewHash'>): string =>
  sha256(Buffer.from(JSON.stringify(found), 'utf8'));

export function createWithdraw(deps: ReviewDeps, sessions: Sessions): Withdraw {
  const { store } = deps;
  const previews = new Map<string, { hash: string; at: number }>();

  /** What withdrawing posts now, as GitHub has the pull request; INVALID_INPUT `nothingToWithdraw` otherwise. */
  async function withdrawal(
    sessionId: string,
    account: Account,
    signal: AbortSignal,
  ): Promise<Omit<WithdrawPreview, 'previewHash'>> {
    const row = await sessions.refreshHead(sessions.live(sessionId), account, signal);
    const session = sessions.view(row);
    // The newest sign-off that put a check on the pull request, in any of its sessions (a partial one too, once its
    // check was posted): only the tester's Approve on the head, for another base than the current one, still passes
    // where it shouldn't (security review of #301).
    const latest = pullSubmissions(store, row)
      .filter(({ stored }) => stored.submission.record !== null)
      .at(-1);
    const approved = latest?.stored.submission;
    if (
      !latest ||
      !approved ||
      approved.verdict !== 'approve' ||
      !sameLogin(latest.stored.login, account.login) ||
      approved.sha !== session.headSha ||
      latest.session.baseRef === session.currentBaseRef
    )
      throw suiteError('INVALID_INPUT', 'There is no QA check of yours to withdraw on this pull request', {
        data: { reason: 'nothingToWithdraw' },
      });
    const check = session.checklist.check;
    const api = deps.hosting(account.kind);
    if (!signsWithCheckRuns(api.capabilities, account)) {
      // Review Phase 3 plan §3.3.5 (GitLab): the external status check's failed too, and the tester's approval
      // withdrawn while it stands, each in the preview and its hash.
      const { repository, number } = session;
      const external = api.capabilities.externalChecks
        ? await api.externalCheck(account.id, repository, number, check, signal)
        : null;
      const unapprove =
        !api.capabilities.requestChanges &&
        (await api.reviews(account.id, repository, number, signal)).items.some(
          (review) => review.state === 'APPROVED' && sameLogin(review.login, account.login),
        );
      return {
        sha: approved.sha,
        record: { kind: 'status', context: check, state: 'failure', description: TITLE },
        externalCheck: external === null ? null : { name: external.name, status: 'failed' },
        unapprove,
      };
    }
    const was = quiet(inline(latest.session.baseRef));
    const now = quiet(inline(session.currentBaseRef));
    return {
      sha: approved.sha,
      record: {
        kind: 'checkRun',
        name: check,
        conclusion: 'failure',
        title: TITLE,
        summary: `This was signed off for ${was} at ${shortSha(approved.sha)}. The pull request now targets ${now}, so test it again in ${brand.name}.`,
      },
      externalCheck: null,
      unapprove: false,
    };
  }

  return {
    async preview(sessionId, signal) {
      const account = requireAccount(deps.accounts, sessions.live(sessionId).repository.host);
      const found = await withdrawal(sessionId, account, signal);
      const hash = hashOf(found);
      const now = deps.now().getTime();
      for (const [id, old] of previews) if (now - old.at > PREVIEW_TTL_MS) previews.delete(id);
      previews.set(sessionId, { hash, at: now });
      return { previewHash: hash, ...found };
    },

    async post({ sessionId, previewHash }, signal) {
      const row = sessions.live(sessionId);
      const { account, api } = requireHost(deps, row.repository.host);
      const previewed = previews.get(sessionId);
      if (!previewed || previewed.hash !== previewHash)
        throw suiteError('PREVIEW_REQUIRED', 'Preview the withdrawal first', { data: { reason: 'missing' } });
      if (deps.now().getTime() - previewed.at > PREVIEW_TTL_MS) {
        previews.delete(sessionId);
        throw suiteError('PREVIEW_REQUIRED', 'The preview is too old: preview it again', {
          data: { reason: 'expired' },
        });
      }
      // Taken before anything is awaited, so a second press can't post it again.
      previews.delete(sessionId);
      const found = await withdrawal(sessionId, account, signal);
      if (hashOf(found) !== previewHash)
        throw suiteError('PREVIEW_REQUIRED', 'The withdrawal changed since its preview', {
          data: { reason: 'mismatch' },
        });
      const { record } = found;
      const item =
        record.kind === 'checkRun'
          ? await api.createCheckRun(
              account.id,
              row.repository,
              {
                name: record.name,
                headSha: found.sha,
                conclusion: 'failure',
                title: record.title,
                summary: record.summary,
                detailsUrl: null,
              },
              signal,
            )
          : await api.createStatus(
              account.id,
              row.repository,
              found.sha,
              { context: record.context, state: 'failure', description: record.description, targetUrl: null },
              signal,
            );
      // Plan §3.3.5 (GitLab): the external status check's failed, then the tester's approval withdrawn.
      let external: WithdrawRecord['external'] = null;
      if (found.externalCheck !== null) {
        const check = await api.externalCheck(
          account.id,
          row.repository,
          row.number,
          found.externalCheck.name,
          signal,
        );
        if (check !== null) {
          const answered = await api.respondExternalCheck(
            account.id,
            row.repository,
            row.number,
            { checkId: check.id, sha: found.sha, status: 'failed' },
            signal,
          );
          external = { id: answered.id, url: answered.url };
        }
      }
      let unapproved: boolean | null = null;
      if (found.unapprove)
        unapproved = await api.unapprove(account.id, row.repository, row.number, signal).then(
          () => true,
          () => false,
        );
      deps.logger.info('Withdrew a QA check after a retarget', { sessionId, kind: record.kind });
      return { record: { kind: record.kind, id: item.id, url: item.url }, external, unapproved };
    },
  };
}
