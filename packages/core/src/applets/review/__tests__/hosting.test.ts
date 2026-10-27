import type { Account, RepoRef } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { createGitHubApi } from '../github/client';
import { ana, fakeAccounts, harness, sha, shop, type Harness } from './fakes';

// Review Phase 3 plan §3.3.4 (PR 3): one provider interface for every code host. Each service asks for the provider of
// the account it uses, found by the repository's host whatever its kind, and branches on the provider's capabilities,
// never on its kind. GitLab's real client arrives with PR 4; here an in-memory GitLab-shaped fake stands in for it.

const gil: Account = { ...ana, id: 'acc-gil', kind: 'gitlab', host: 'gitlab.com', login: 'gil' };
const web: RepoRef = { host: 'gitlab.com', owner: 'acme/web', name: 'shop' };

async function passed(h: Harness, repository: RepoRef) {
  const session = await h.service.sessions.start(
    { repository, number: 128, checklist: { kind: 'file', id: 'smoke' } },
    h.signal,
  );
  for (const step of session.steps)
    h.service.sessions.setStep({ sessionId: session.id, stepId: step.id, result: 'pass' });
  return session;
}

describe('the provider seam', () => {
  it('asks the provider of the account that signs in to the repository’s host', async () => {
    const h = harness([ana, gil]);

    await h.service.pulls.list(web, 'all', h.signal);
    expect(h.gitlab.calls).toEqual(['pulls', 'reviewRequested']);
    expect(h.github.calls).toEqual([]);

    await h.service.pulls.list(shop, 'all', h.signal);
    expect(h.github.calls).toEqual(['pulls', 'reviewRequested']);
  });

  it('reads a repository by the kind of the account that signs in to its host: a self-managed GitLab too', async () => {
    const h = harness([ana, { ...gil, host: 'git.acme.test' }]);

    const found = await h.service.repositories.resolve(
      { text: 'https://git.acme.test/acme/web/shop' },
      h.signal,
    );

    expect(found).toMatchObject({
      repository: { host: 'git.acme.test', owner: 'acme/web', name: 'shop' },
      accountId: gil.id,
    });
    expect(h.gitlab.calls).toEqual(['repository']);
  });

  it('posts a check run only where the host has them, and a commit status elsewhere, for an App sign-in too', async () => {
    const h = harness([ana, gil]);

    const onGitHub = await passed(h, shop);
    expect(
      (await h.service.submit.preview({ sessionId: onGitHub.id, verdict: 'approve', summary: '' }, h.signal))
        .record,
    ).toMatchObject({ kind: 'checkRun' });

    const onGitLab = await passed(h, web);
    const shown = await h.service.submit.preview(
      { sessionId: onGitLab.id, verdict: 'approve', summary: '' },
      h.signal,
    );
    expect(shown.record).toMatchObject({ kind: 'status', context: 'QA', state: 'success' });
    await h.service.submit.post({ sessionId: onGitLab.id, previewHash: shown.previewHash }, h.signal);
    expect(h.gitlab.posts.map((post) => post.kind)).toEqual(['review', 'comment', 'status']);
  });

  it('blocks Approve on a moved head where the host pins an approval to the head', async () => {
    const h = harness([ana, gil]);
    const onGitLab = await passed(h, web);
    h.gitlab.pullRequests[0]!.headSha = sha('b');

    await expect(
      h.service.submit.preview({ sessionId: onGitLab.id, verdict: 'approve', summary: '' }, h.signal),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'headMoved' } });
    // Request changes and Comment only stay open, as on GitHub, where a moved head is only a warning.
    expect(
      (await h.service.submit.preview({ sessionId: onGitLab.id, verdict: 'comment', summary: '' }, h.signal))
        .warnings,
    ).toContain('headMoved');
    const onGitHub = await passed(h, shop);
    h.github.pullRequests[0]!.headSha = sha('b');
    expect(
      (await h.service.submit.preview({ sessionId: onGitHub.id, verdict: 'approve', summary: '' }, h.signal))
        .warnings,
    ).toContain('headMoved');
  });

  it('leaves out preflight’s App and ruleset advice where the host has no check runs or installations', async () => {
    const h = harness([ana, gil]);
    h.gitlab.admin = true;
    h.gitlab.branchRulesOf.set('main', {
      reviewsRequired: 1,
      dismissStale: true,
      checks: [{ context: 'QA', app: true }],
      skippedChecks: 0,
    });
    h.gitlab.installed = { items: [], truncated: false };

    const found = await h.service.preflight({ repository: web, number: 128 }, h.signal);

    expect(found.warnings).not.toContain('appNotInstalled');
    expect(found.warnings).not.toContain('statusNotAccepted');
    expect(found.recommendedRuleset).toBeNull();
    expect(h.gitlab.calls).not.toContain('installedRepositories');
  });

  it('withdraws with a commit status where the host has no check runs', async () => {
    const h = harness([ana, gil]);
    const session = await passed(h, web);
    const shown = await h.service.submit.preview(
      { sessionId: session.id, verdict: 'approve', summary: '' },
      h.signal,
    );
    await h.service.submit.post({ sessionId: session.id, previewHash: shown.previewHash }, h.signal);
    h.gitlab.pullRequests[0]!.baseRef = 'release/1.x';

    expect((await h.service.withdraw.preview(session.id, h.signal)).record).toMatchObject({ kind: 'status' });
  });
});

describe('the GitHub client as a provider', () => {
  it('is GitHub with every GitHub capability, and no external status checks', async () => {
    const github = createGitHubApi(fakeAccounts([ana]));
    expect(github.kind).toBe('github');
    expect(github.capabilities).toEqual({
      checkRuns: true,
      appIdentity: true,
      installations: true,
      approvalPinnedToHead: false,
      externalChecks: false,
      requestChanges: true,
    });
    expect(await github.externalCheck(ana.id, shop, 128, 'QA', new AbortController().signal)).toBeNull();
  });

  it('refuses a nested owner before sending anything: a GitHub repository is never in a subgroup', async () => {
    const github = createGitHubApi(fakeAccounts([ana]));
    const nested = { ...shop, owner: 'acme/web' };
    const signal = new AbortController().signal;
    // The fake accounts reject every request with a plain Error, so INVALID_INPUT means nothing was sent.
    await expect(github.pull(ana.id, nested, 128, signal)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(github.reviewRequested(ana.id, nested, signal)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    await expect(github.compare(ana.id, nested, sha('a'), sha('b'), signal)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });
});
