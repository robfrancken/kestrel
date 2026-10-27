import { afterEach, describe, expect, it } from 'vitest';

import { reviewScenario } from './helpers';

// Review Phase 3 plan §6.7 in the mock: a GitLab account, acme/web/storefront in a subgroup, and a sign-off that
// approves on the head, answers the project's external status check, and withdraws the approval on Request changes.

const storefront = { host: 'gitlab.com', owner: 'acme/web', name: 'storefront' };

let close: (() => void) | null = null;
afterEach(() => close?.());

function start() {
  const ctx = reviewScenario();
  close = ctx.close;
  return ctx.core;
}

describe('GitLab in the mock', () => {
  it('is signed in to gitlab.com with a token, and lists the project in its subgroup', async () => {
    const core = start();
    const gitlab = (await core.accounts.list()).find((a) => a.kind === 'gitlab')!;
    expect(gitlab).toMatchObject({
      host: 'gitlab.com',
      auth: 'token',
      tokenExpiresAt: expect.any(String) as string,
    });
    expect((await core.review.repositories.list({ accountId: gitlab.id })).items).toEqual([storefront]);
    const resolved = await core.review.repositories.resolve({
      text: 'https://gitlab.com/acme/web/storefront/-/merge_requests/12',
    });
    expect(resolved).toMatchObject({ repository: storefront, accountId: gitlab.id, defaultBranch: 'main' });
    const pulls = await core.review.pulls.list({ repository: storefront, filter: 'all' });
    expect(pulls.map((p) => p.url)).toContain('https://gitlab.com/acme/web/storefront/-/merge_requests/12');
  });

  it('refuses a bot token and a host another kind signs in to', async () => {
    const core = start();
    await expect(core.accounts.addToken({ kind: 'gitlab', token: 'glbot-123' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'botToken' },
    });
    await expect(
      core.accounts.addToken({ kind: 'github', host: 'gitlab.com', token: 'ghp_x' }),
    ).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'hostKindTaken' },
    });
  });

  it('approves with a status and the external check, then withdraws the approval on Request changes', async () => {
    const core = start();
    const session = await core.review.sessions.start({
      repository: storefront,
      number: 12,
      checklist: { kind: 'builtIn' },
    });
    for (const step of session.steps)
      await core.review.sessions.setStep({ sessionId: session.id, stepId: step.id, result: 'pass' });
    const approve = await core.review.submit.preview({
      sessionId: session.id,
      verdict: 'approve',
      summary: '',
    });
    expect(approve.record).toMatchObject({ kind: 'status', context: 'QA', state: 'success' });
    expect(approve).toMatchObject({ externalCheck: { name: 'QA', status: 'passed' }, unapprove: false });
    const posted = await core.review.submit.post({ sessionId: session.id, previewHash: approve.previewHash });
    expect(posted.external).not.toBeNull();
    const change = await core.review.submit.preview({
      sessionId: session.id,
      verdict: 'requestChanges',
      summary: '',
    });
    expect(change).toMatchObject({ unapprove: true, externalCheck: { name: 'QA', status: 'failed' } });
    expect(change.warnings).toContain('approvalWithdrawn');
  });

  it('warns that the project keeps approvals after new commits', async () => {
    const core = start();
    expect((await core.review.preflight({ repository: storefront, number: 12 })).warnings).toContain(
      'approvalsKept',
    );
  });
});
