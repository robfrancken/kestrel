import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { ChecklistChoice, RepoRef } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { afterAll, expect } from 'vitest';

import { chosenFolder, contract, nextEvent } from './_harness';

// review.* (review design §3.3–§3.6). Owner: WP 14.3, which runs the core against the fake GitHub (test/fake-github);
// the cases that sign in stay mock-only until WP 14.2's accounts service and fake GitHub are merged.
// Both serve acme/shop with the same pull requests: #128 asks for the user's review, #134 is the user's own and its
// base (release/1.x) has an invalid checklist; main's project file has the Smoke test and Design review checklists.

const shop: RepoRef = { host: 'github.com', owner: 'acme', name: 'shop' };

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Signs in through the device flow (check runs) or with a token (commit statuses). */
async function signIn(core: CoreClient, auth: 'app' | 'token' = 'app'): Promise<string> {
  if (auth === 'token') return (await core.accounts.addToken({ kind: 'github', token: 'ghp_contract' })).id;
  const done = new Promise<string>((resolve, reject) => {
    const off = core.on('accounts.signIn.changed', (change) => {
      if (change.state === 'waiting' || change.state === 'slowDown') return;
      off();
      if (change.state === 'done' && change.accountId) resolve(change.accountId);
      else reject(new Error(`Sign-in ended ${change.state}`));
    });
  });
  await core.accounts.signIn.start({ kind: 'github' });
  return done;
}

/** A session on `number` with every step passed. */
async function passedSession(
  core: CoreClient,
  number = 128,
  checklist: ChecklistChoice = { kind: 'file', id: 'smoke' },
) {
  const session = await core.review.sessions.start({ repository: shop, number, checklist });
  for (const step of session.steps)
    await core.review.sessions.setStep({ sessionId: session.id, stepId: step.id, result: 'pass' });
  return session;
}

const SLOW = { mockOnly: '14.3', timeout: 15_000 };

contract('review', ({ test }) => {
  test('needs an account for the repository host, and says which host', async ({ core }) => {
    await expect(core.review.pulls.list({ repository: shop, filter: 'all' })).rejects.toMatchObject({
      code: 'ACCOUNT_REQUIRED',
      data: { host: 'github.com' },
    });
    expect(await core.review.repositories.resolve({ text: 'https://github.com/acme/shop/pull/128' })).toEqual(
      {
        repository: shop,
        accountId: null,
        defaultBranch: null,
        canPush: null,
      },
    );
  });

  test(
    'resolves a repository and lists its open pull requests by filter',
    async ({ core }) => {
      const accountId = await signIn(core, 'token');
      expect(await core.review.repositories.resolve({ text: 'acme/shop' })).toEqual({
        repository: shop,
        accountId,
        defaultBranch: 'main',
        canPush: true,
      });
      const all = await core.review.pulls.list({ repository: shop, filter: 'all' });
      expect(all.map((p) => p.number)).toEqual(expect.arrayContaining([128, 134]));
      const requested = await core.review.pulls.list({ repository: shop, filter: 'reviewRequested' });
      expect(requested.every((p) => p.reviewRequestedFromMe)).toBe(true);
      expect(requested.map((p) => p.number)).toContain(128);
      const mine = await core.review.pulls.list({ repository: shop, filter: 'mine' });
      expect(mine.map((p) => p.number)).toEqual([134]);
      const detail = await core.review.pulls.get({ repository: shop, number: 128 });
      expect(detail).toMatchObject({ number: 128, baseRef: 'main', mine: false, lastSession: null });
      expect(detail.commits).toBeGreaterThan(0);
      await expect(core.review.pulls.get({ repository: shop, number: 99_999 })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
      await expect(core.review.repositories.resolve({ text: 'not a repository' })).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      });
    },
    { mockOnly: '14.3' },
  );

  test(
    "reads checklists from the base branch's project file, and explains an invalid one",
    async ({ core }) => {
      await signIn(core, 'token');
      const main = await core.review.checklists.list({ repository: shop, baseRef: 'main' });
      expect(main.checklists.map((c) => [c.id, c.check, c.default])).toEqual([
        ['smoke', 'QA', true],
        ['design', 'Design', false],
      ]);
      expect(main.source?.ref).toBe('main');
      expect(main.problem).toBeNull();
      const invalid = await core.review.checklists.list({ repository: shop, baseRef: 'release/1.x' });
      expect(invalid.checklists).toEqual([]);
      expect(invalid.problem?.message).toMatch(/steps/);
      const none = await core.review.checklists.list({ repository: shop, baseRef: 'no-such-branch' });
      expect(none).toMatchObject({ checklists: [], check: 'QA', source: null, problem: null });
    },
    { mockOnly: '14.3' },
  );

  test(
    'pins the head as the tested commit, keeps one current session, and starts over on request',
    async ({ core, openWindow }) => {
      await signIn(core, 'token');
      const pr = await core.review.pulls.get({ repository: shop, number: 128 });
      const other = openWindow('other');
      const created = nextEvent(other, 'review.sessions.changed');
      const session = await core.review.sessions.start({
        repository: shop,
        number: 128,
        checklist: { kind: 'file', id: 'smoke' },
      });
      expect(await created).toEqual({ sessionId: session.id, reason: 'created' });
      expect(session).toMatchObject({
        testedSha: pr.headSha,
        headSha: pr.headSha,
        state: 'open',
        mine: false,
      });
      expect(session.checklist).toMatchObject({ kind: 'file', id: 'smoke', check: 'QA' });
      expect(session.steps.every((step) => step.result === null && !step.addedByTester)).toBe(true);
      const again = await core.review.sessions.start({
        repository: shop,
        number: 128,
        checklist: { kind: 'builtIn' },
      });
      expect(again.id).toBe(session.id);
      const restarted = await core.review.sessions.start({
        repository: shop,
        number: 128,
        checklist: { kind: 'builtIn' },
        restart: true,
      });
      expect(restarted.id).not.toBe(session.id);
      expect(restarted.checklist.kind).toBe('builtIn');
      expect((await core.review.sessions.get({ sessionId: session.id })).state).toBe('superseded');
      await expect(
        core.review.sessions.setStep({ sessionId: session.id, stepId: session.steps[0]!.id, result: 'pass' }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
      const listed = await core.review.sessions.list({ repository: shop, state: 'open' });
      expect(listed.map((s) => s.id)).toEqual([restarted.id]);
    },
    { mockOnly: '14.3' },
  );

  test(
    "records results, notes, a URL target and the tester's own steps",
    async ({ core }) => {
      await signIn(core, 'token');
      const session = await core.review.sessions.start({
        repository: shop,
        number: 128,
        checklist: { kind: 'builtIn' },
      });
      const first = session.steps[0]!.id;
      await core.review.sessions.setStep({
        sessionId: session.id,
        stepId: first,
        result: 'fail',
        note: 'Second stays paid',
      });
      const updated = await core.review.sessions.update({
        sessionId: session.id,
        patch: {
          target: { kind: 'url', url: 'https://staging.acme.test/orders' },
          environment: { browser: 'Firefox' },
          extraSteps: ['Totals update without a reload'],
        },
      });
      expect(updated.target).toEqual({ kind: 'url', url: 'https://staging.acme.test/orders' });
      expect(updated.environment.browser).toBe('Firefox');
      expect(updated.environment.os).not.toBe('');
      const added = updated.steps.at(-1)!;
      expect(added).toMatchObject({
        title: 'Totals update without a reload',
        addedByTester: true,
        result: null,
      });
      await core.review.sessions.setStep({ sessionId: session.id, stepId: added.id, result: 'pass' });
      const read = await core.review.sessions.get({ sessionId: session.id });
      expect(read.steps[0]).toMatchObject({ result: 'fail', note: 'Second stays paid' });
      expect(read.steps.at(-1)).toMatchObject({ id: added.id, result: 'pass' });
      await expect(
        core.review.sessions.setStep({ sessionId: session.id, stepId: 'no-such-step', result: 'pass' }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    },
    { mockOnly: '14.3' },
  );

  test(
    'approves only when every step passed or was set aside, and posts a review, a comment and a check run',
    async ({ core }) => {
      await signIn(core);
      const open = await core.review.sessions.start({
        repository: shop,
        number: 128,
        checklist: { kind: 'file', id: 'smoke' },
      });
      await expect(
        core.review.submit.preview({ sessionId: open.id, verdict: 'approve', summary: '' }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'stepsUnanswered' } });
      const session = await passedSession(core);
      const preview = await core.review.submit.preview({
        sessionId: session.id,
        verdict: 'approve',
        summary: 'Lovely.',
      });
      expect(preview.review.event).toBe('APPROVE');
      expect(preview.record).toMatchObject({ kind: 'checkRun', name: 'QA', conclusion: 'success' });
      expect(preview.comment.mode).toBe('create');
      expect(preview.comment.body).toContain('<!-- suite:review-summary -->');
      expect(preview.warnings).not.toContain('headMoved');
      const submission = await core.review.submit.post({
        sessionId: session.id,
        previewHash: preview.previewHash,
      });
      expect(submission).toMatchObject({
        verdict: 'approve',
        sha: session.testedSha,
        state: 'posted',
        error: null,
      });
      expect(submission.review?.url).toMatch(/^https:\/\//);
      expect(submission.comment?.url).toMatch(/^https:\/\//);
      expect(submission.record?.kind).toBe('checkRun');
      expect((await core.review.sessions.get({ sessionId: session.id })).state).toBe('submitted');
      const listed = await core.review.pulls.get({ repository: shop, number: 128 });
      expect(listed.lastSession).toMatchObject({ id: session.id, verdict: 'approve', state: 'submitted' });

      // Signing off again updates the same summary comment and adds a failing check run.
      const again = await core.review.submit.preview({
        sessionId: session.id,
        verdict: 'requestChanges',
        summary: '',
      });
      expect(again.comment.mode).toBe('update');
      expect(again.record).toMatchObject({ kind: 'checkRun', conclusion: 'failure' });
      const second = await core.review.submit.post({ sessionId: session.id, previewHash: again.previewHash });
      expect(second.comment?.id).toBe(submission.comment?.id);
      expect(second.record?.id).not.toBe(submission.record?.id);
    },
    SLOW,
  );

  test(
    'posts exactly what was previewed: a changed result or an unknown hash needs a new preview',
    async ({ core }) => {
      await signIn(core, 'token');
      const session = await passedSession(core);
      const preview = await core.review.submit.preview({
        sessionId: session.id,
        verdict: 'approve',
        summary: '',
      });
      await expect(
        core.review.submit.post({ sessionId: session.id, previewHash: 'e'.repeat(64) }),
      ).rejects.toMatchObject({ code: 'PREVIEW_REQUIRED' });
      await core.review.sessions.setStep({
        sessionId: session.id,
        stepId: session.steps[0]!.id,
        result: 'na',
      });
      await expect(
        core.review.submit.post({ sessionId: session.id, previewHash: preview.previewHash }),
      ).rejects.toMatchObject({ code: 'PREVIEW_REQUIRED', data: { reason: 'mismatch' } });
    },
    { mockOnly: '14.3' },
  );

  test(
    'signed in with a token, posts a commit status instead of a check run, and nothing for Comment only',
    async ({ core }) => {
      await signIn(core, 'token');
      const session = await passedSession(core);
      const approve = await core.review.submit.preview({
        sessionId: session.id,
        verdict: 'approve',
        summary: '',
      });
      expect(approve.record).toMatchObject({ kind: 'status', context: 'QA', state: 'success' });
      expect(approve.warnings).toContain('tokenNoChecks');
      const comment = await core.review.submit.preview({
        sessionId: session.id,
        verdict: 'comment',
        summary: '',
      });
      expect(comment.review.event).toBe('COMMENT');
      expect(comment.record).toEqual({ kind: 'none' });
      const posted = await core.review.submit.post({
        sessionId: session.id,
        previewHash: comment.previewHash,
      });
      expect(posted.record).toBeNull();
      expect(posted.state).toBe('posted');
    },
    { mockOnly: '14.3' },
  );

  test(
    'offers only Comment only on your own pull request',
    async ({ core }) => {
      await signIn(core, 'token');
      // Its base (release/1.x) has an invalid checklist file, so it is tested with the built-in one.
      const session = await passedSession(core, 134, { kind: 'builtIn' });
      expect(session.mine).toBe(true);
      for (const verdict of ['approve', 'requestChanges'] as const)
        await expect(
          core.review.submit.preview({ sessionId: session.id, verdict, summary: '' }),
        ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'ownPullRequest' } });
      const preview = await core.review.submit.preview({
        sessionId: session.id,
        verdict: 'comment',
        summary: '',
      });
      expect(preview.warnings).toContain('ownPullRequest');
    },
    { mockOnly: '14.3' },
  );

  test(
    "puts a sign-off on the active Project's timeline",
    async ({ core }) => {
      await signIn(core, 'token');
      const dir = mkdtempSync(path.join(tmpdir(), 'suite-contract-review-'));
      dirs.push(dir);
      const project = await core.projects.create({ rootPath: await chosenFolder(core, dir) });
      const session = await core.review.sessions.start({
        repository: shop,
        number: 128,
        checklist: { kind: 'builtIn' },
        projectId: project.id,
        environmentKey: project.environments[0]?.key,
      });
      for (const step of session.steps)
        await core.review.sessions.setStep({ sessionId: session.id, stepId: step.id, result: 'pass' });
      const preview = await core.review.submit.preview({
        sessionId: session.id,
        verdict: 'approve',
        summary: '',
      });
      const appended = nextEvent(core, 'timeline.appended');
      await core.review.submit.post({ sessionId: session.id, previewHash: preview.previewHash });
      const { event } = await appended;
      expect(event).toMatchObject({
        projectId: project.id,
        applet: 'review',
        kind: 'reviewSignOff',
        outcome: 'ok',
        targetRef: `acme/shop#128@${session.testedSha.slice(0, 7)}`,
      });
      expect(event.data).toMatchObject({ number: 128, verdict: 'approve', checkName: 'QA', failed: 0 });
    },
    { mockOnly: '14.3' },
  );

  test(
    'removes a session',
    async ({ core }) => {
      await signIn(core, 'token');
      const session = await core.review.sessions.start({
        repository: shop,
        number: 128,
        checklist: { kind: 'builtIn' },
      });
      await core.review.sessions.remove({ sessionId: session.id });
      await expect(core.review.sessions.get({ sessionId: session.id })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
    },
    { mockOnly: '14.3' },
  );

  test('refuses a repository part that could leave its API path, and unknown patch keys', async ({
    core,
  }) => {
    await expect(
      core.review.pulls.list({ repository: { ...shop, owner: '../admin' }, filter: 'all' }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(
      core.review.sessions.update({ sessionId: 's1', patch: { state: 'submitted' } as never }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });
});
