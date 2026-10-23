import type { RepoRef } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { PROJECT_IDS } from '#mock-core/fixtures/projects';
import { record, setup, until } from '../helpers';

// The mock's review fixtures (review design §5.2) that the browser specs rely on, beyond what the contract cases check
// on both targets: the scenarios, a moved head, a partial sign-off, the App not installed, the rate limit, and sign-in
// outcomes by client ID.

const shop: RepoRef = { host: 'github.com', owner: 'acme', name: 'shop' };
const repo = (name: string): RepoRef => ({ ...shop, name });
const NOW = '2026-10-21T10:00:00.000Z';

let teardown: (() => void) | null = null;
afterEach(() => {
  teardown?.();
  teardown = null;
});

function start(scenario: 'review' | 'review-empty' | 'default' = 'review') {
  const ctx = setup({ scenario, now: () => new Date(NOW) });
  teardown = ctx.close;
  return ctx;
}

describe('the review scenarios', () => {
  it("starts signed in as ana, with the shop Project's repository named in its project file", async () => {
    const { core } = start();
    const [account] = await core.accounts.list();
    expect(account).toMatchObject({ login: 'ana', host: 'github.com', auth: 'app', state: 'ok' });
    expect(await core.review.repositories.resolve({ projectId: PROJECT_IDS.shop })).toEqual({
      repository: shop,
      accountId: account!.id,
      defaultBranch: 'main',
      canPush: true,
    });
    expect(await core.review.repositories.list({ accountId: account!.id })).toEqual({
      items: [shop, repo('blog'), repo('limits'), repo('docs')],
      truncated: false,
    });
  });

  it('lists four pull requests, #131 tested and approved two commits ago', async () => {
    const { core } = start();
    const pulls = await core.review.pulls.list({ repository: shop, filter: 'all' });
    expect(pulls.map((p) => p.number)).toEqual([128, 134, 131, 132]);
    const vat = pulls.find((p) => p.number === 131)!;
    expect(vat).toMatchObject({ fork: true, reviewRequestedFromMe: true });
    expect(vat.lastSession).toMatchObject({ verdict: 'approve', state: 'submitted' });
    expect(vat.lastSession!.testedSha).not.toBe(vat.headSha);
    expect(pulls.find((p) => p.number === 132)!.draft).toBe(true);
    expect(pulls.find((p) => p.number === 134)!.mine).toBe(true);
  });

  it('starts signed out and without Projects in review-empty', async () => {
    const { core } = start('review-empty');
    expect(await core.accounts.list()).toEqual([]);
    expect(await core.projects.list()).toEqual([]);
  });
});

describe('the mock GitHub', () => {
  it("refuses a repository without the App, and one over GitHub's rate limit", async () => {
    const { core } = start();
    await expect(core.review.pulls.list({ repository: repo('legacy'), filter: 'all' })).rejects.toMatchObject(
      {
        code: 'REMOTE_FORBIDDEN',
        data: { reason: 'appNotInstalled', installUrl: 'https://github.com/apps/mock-app/installations/new' },
      },
    );
    await expect(core.review.pulls.list({ repository: repo('limits'), filter: 'all' })).rejects.toMatchObject(
      {
        code: 'RATE_LIMITED',
        data: { resetAt: '2026-10-21T10:30:00.000Z' },
      },
    );
    expect(await core.review.pulls.list({ repository: repo('blog'), filter: 'all' })).toEqual([]);
    await expect(core.review.pulls.list({ repository: repo('nope'), filter: 'all' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it("moves #132's head once a session starts: Post needs the moved head acknowledged", async () => {
    const { core } = start();
    const session = await core.review.sessions.start({
      repository: shop,
      number: 132,
      checklist: { kind: 'builtIn' },
    });
    const read = await core.review.sessions.get({ sessionId: session.id });
    expect(read.headSha).not.toBe(read.testedSha);
    const preview = await core.review.submit.preview({
      sessionId: session.id,
      verdict: 'comment',
      summary: '',
    });
    expect(preview.warnings).toContain('headMoved');
    await expect(
      core.review.submit.post({ sessionId: session.id, previewHash: preview.previewHash }),
    ).rejects.toMatchObject({
      code: 'REVIEW_STALE',
      data: { testedSha: read.testedSha, headSha: read.headSha },
    });
    const posted = await core.review.submit.post({
      sessionId: session.id,
      previewHash: preview.previewHash,
      acknowledge: ['headMoved'],
    });
    expect(posted).toMatchObject({ state: 'posted', sha: read.testedSha });
    const restarted = await core.review.sessions.start({
      repository: shop,
      number: 132,
      checklist: { kind: 'builtIn' },
      restart: true,
    });
    expect(restarted.testedSha).toBe(read.headSha);
    expect((await core.review.sessions.get({ sessionId: restarted.id })).headSha).toBe(read.headSha);
  });

  it("fails #131's first check run, so the sign-off is partial until Retry the rest", async () => {
    const { core } = start();
    const session = await core.review.sessions.start({
      repository: shop,
      number: 131,
      checklist: { kind: 'builtIn' },
      restart: true,
    });
    for (const step of session.steps)
      await core.review.sessions.setStep({ sessionId: session.id, stepId: step.id, result: 'pass' });
    const preview = await core.review.submit.preview({
      sessionId: session.id,
      verdict: 'approve',
      summary: '',
    });
    const partial = await core.review.submit.post({
      sessionId: session.id,
      previewHash: preview.previewHash,
    });
    expect(partial).toMatchObject({ state: 'partial', record: null, error: { code: 'REMOTE_FORBIDDEN' } });
    expect(partial.review).not.toBeNull();
    expect(partial.comment).not.toBeNull();
    expect((await core.review.sessions.get({ sessionId: session.id })).state).toBe('open');
    const retried = await core.review.submit.post({ sessionId: session.id, retry: partial.id });
    expect(retried).toMatchObject({ id: partial.id, state: 'posted', error: null, review: partial.review });
    expect(retried.record?.kind).toBe('checkRun');
    expect((await core.review.sessions.get({ sessionId: session.id })).state).toBe('submitted');
  });

  it('ends a sign-in as denied or expired by client ID, and completes it otherwise', async () => {
    const { core } = start('default');
    const states = record(core, ['accounts.signIn.changed']);
    const denied = await core.accounts.signIn.start({ kind: 'github', clientId: 'Iv1.denied' });
    const expired = await core.accounts.signIn.start({ kind: 'github', clientId: 'Iv1.expired' });
    const ok = await core.accounts.signIn.start({
      kind: 'github',
      host: 'github.acme.internal',
      memoryOnly: true,
    });
    const final = (flowId: string) =>
      states.find((s) => s.payload.flowId === flowId && s.payload.state !== 'waiting')?.payload;
    await until(() => [denied, expired, ok].every((flow) => final(flow.flowId) !== undefined));
    expect(final(denied.flowId)?.state).toBe('denied');
    expect(final(expired.flowId)?.state).toBe('expired');
    expect(final(ok.flowId)?.state).toBe('done');
    const [account] = await core.accounts.list();
    expect(account).toMatchObject({
      id: final(ok.flowId)?.accountId,
      host: 'github.acme.internal',
      memoryOnly: true,
    });
  });

  it("marks an ad-hoc checklist's steps as the tester's and names each checklist's source in what is posted", async () => {
    const { core } = start();
    const adhoc = await core.review.sessions.start({
      repository: shop,
      number: 128,
      checklist: { kind: 'adhoc', name: 'Quick look', steps: ['Opens', 'Saves'] },
    });
    expect(adhoc.steps.every((step) => step.addedByTester)).toBe(true);
    const extra = await core.review.sessions.update({
      sessionId: adhoc.id,
      patch: { extraSteps: ['Prints'] },
    });
    expect(extra.steps.map((step) => step.title)).toEqual(['Opens', 'Saves', 'Prints']);
    const preview = await core.review.submit.preview({
      sessionId: adhoc.id,
      verdict: 'comment',
      summary: '',
    });
    expect(preview.comment.body).toContain('Checklist: Quick look (added by the tester)');
    const file = await core.review.sessions.start({
      repository: shop,
      number: 128,
      checklist: { kind: 'file', id: 'smoke' },
      restart: true,
    });
    const filePreview = await core.review.submit.preview({
      sessionId: file.id,
      verdict: 'comment',
      summary: '',
    });
    expect(filePreview.comment.body).toContain('Checklist: Smoke test, from main');
  });

  it('cancels a sign-in only for the window that started it', async () => {
    const { mock, core } = start('default');
    const flow = await core.accounts.signIn.start({ kind: 'github' });
    const other = mock.createClient({ windowId: 'w2' });
    await expect(other.accounts.signIn.cancel({ flowId: flow.flowId })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await core.accounts.signIn.cancel({ flowId: flow.flowId });
    await expect(core.accounts.signIn.cancel({ flowId: flow.flowId })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('lists no installed repositories for a token account', async () => {
    const { core } = start('default');
    const account = await core.accounts.addToken({ kind: 'github', token: 'ghp_mock' });
    expect(await core.review.repositories.list({ accountId: account.id })).toEqual({
      items: [],
      truncated: false,
    });
  });
});
