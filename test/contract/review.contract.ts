import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { ChecklistChoice, RepoRef } from '@suite/contracts';
import { useTestGitHub, useTestGitLab } from '@suite/core';
import { startFakeGitHub, type FakeGitHub } from '@suite/fake-github';
import { startFakeGitLab, type FakeGitLab } from '@suite/fake-gitlab';
import type { CoreClient } from '@suite/rpc';
import { afterAll, beforeAll, expect } from 'vitest';

import { chosenFolder, contract, nextEvent } from './_harness';

// review.* (review design §3.3–§3.6). Owner: WP 14.3, which runs the core against the fake GitHub (test/fake-github).
// Both serve acme/shop with the same pull requests: #128 asks for the user's review, #134 is the user's own and its
// base (release/1.x) has an invalid checklist; main's project file has the Smoke test and Design review checklists.
// Review Phase 3 (PR 4): gitlab.com is the fake GitLab (test/fake-gitlab), with acme/web/storefront as the mock has it.

const shop: RepoRef = { host: 'github.com', owner: 'acme', name: 'shop' };

let fake: FakeGitHub;
let gitlab: FakeGitLab;
beforeAll(async () => {
  fake = await startFakeGitHub();
  useTestGitHub(fake.url);
  gitlab = await startFakeGitLab();
  useTestGitLab(gitlab.url);
});

const dirs: string[] = [];
afterAll(async () => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  useTestGitHub(null);
  useTestGitLab(null);
  await Promise.all([fake.close(), gitlab.close()]);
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

const SLOW = { timeout: 15_000 };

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

  test('resolves a repository and lists its open pull requests by filter', async ({ core }) => {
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
  });

  test("reads checklists from the base branch's project file, and explains an invalid one", async ({
    core,
  }) => {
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
  });

  test('pins the head as the tested commit, keeps one current session, and starts over on request', async ({
    core,
    openWindow,
  }) => {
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
  });

  test("records results, notes, a URL target and the tester's own steps", async ({ core }) => {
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
  });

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

  test('posts exactly what was previewed: a changed result or an unknown hash needs a new preview', async ({
    core,
  }) => {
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
  });

  test('signed in with a token, posts a commit status instead of a check run, and nothing for Comment only', async ({
    core,
  }) => {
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
  });

  test('offers only Comment only on your own pull request', async ({ core }) => {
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
  });

  test("puts a sign-off on the active Project's timeline", async ({ core }) => {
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
  });

  test('removes a session', async ({ core }) => {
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
  });

  // Review Phase 2 (plan §6). The core builds each part in its own PR; until then the case runs on the mock only.

  test("lists the pull request's own checkboxes, and gives a new session Phase 2's defaults", async ({
    core,
  }) => {
    await signIn(core, 'token');
    const own = await core.review.pulls.get({ repository: shop, number: 134 });
    // The fixture's template comment holds a third checkbox, which is skipped.
    expect(own.checkboxes).toEqual([
      'Out-of-stock products say Back soon',
      'The badge reads well on a phone',
    ]);
    const session = await core.review.sessions.start({
      repository: shop,
      number: 128,
      checklist: { kind: 'file', id: 'smoke' },
    });
    expect(session).toMatchObject({ currentBaseRef: session.baseRef, updatedFrom: null });
    for (const step of session.steps)
      expect(step).toMatchObject({ retest: false, previous: null, evidence: 0 });
  });

  test('compares the tested commit with a moved head, and updates to it', async ({ core, target }) => {
    await signIn(core, 'token');
    // #132's head moves as soon as a session starts on it: the mock does it, the fake GitHub is told.
    const session = await core.review.sessions.start({
      repository: shop,
      number: 132,
      checklist: { kind: 'builtIn' },
    });
    const pushed = 'd4c3b2a'.padEnd(40, '0');
    if (target === 'core') fake.push('shop', 132, pushed);
    const first = session.steps[0]!;
    await core.review.sessions.setStep({ sessionId: session.id, stepId: first.id, result: 'pass' });
    const moved = await core.review.sessions.get({ sessionId: session.id });
    const comparison = await core.review.sessions.compare({ sessionId: session.id });
    expect(comparison).toMatchObject({
      testedSha: moved.testedSha,
      headSha: moved.headSha,
      baseChanged: false,
    });
    // Without a clean fast-forward, every answered step is tested again.
    if (comparison.status !== 'ahead' || comparison.truncated) expect(comparison.retest).toEqual([first.id]);
    const updated = await core.review.sessions.updateHead({ sessionId: session.id });
    expect(updated).toMatchObject({
      testedSha: moved.headSha,
      updatedFrom: { sessionId: session.id, sha: moved.testedSha, comparison: comparison.status },
    });
    expect(updated.steps.find((step) => step.id === first.id)).toMatchObject({
      previous: { sha: moved.testedSha, result: 'pass' },
    });
    expect((await core.review.sessions.get({ sessionId: session.id })).state).toBe('superseded');
    await expect(core.review.sessions.updateHead({ sessionId: updated.id })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'headUnchanged' },
    });
    expect(updated.testedSha).toBe(pushed);
    if (target === 'core') fake.push('shop', 132, 'a1b2c3d'.padEnd(40, '0'));
  });

  test('has no QA check to withdraw on a pull request that kept its base', async ({ core }) => {
    await signIn(core, 'token');
    const session = await passedSession(core);
    await expect(core.review.withdraw.preview({ sessionId: session.id })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'nothingToWithdraw' },
    });
  });

  test('keeps screenshots per step by their bytes, exports them to a chosen folder, and refuses an SVG', async ({
    core,
    chooseFiles,
  }) => {
    await signIn(core, 'token');
    const session = await passedSession(core);
    const png =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const added = await core.review.evidence.add({ sessionId: session.id, stepId: 'refunds', data: png });
    expect(added).toMatchObject({ mime: 'image/png', width: 1, height: 1, sha: session.testedSha });
    expect(await core.review.evidence.list({ sessionId: session.id })).toEqual([added]);
    expect(
      (await core.review.sessions.get({ sessionId: session.id })).steps.find((s) => s.id === 'refunds'),
    ).toMatchObject({
      evidence: 1,
    });
    expect((await core.review.evidence.get({ evidenceId: added.id })).evidence).toEqual(added);
    await expect(
      core.review.evidence.add({ sessionId: session.id, stepId: 'refunds', data: btoa('<svg></svg>') }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'unsupportedImage' } });
    const folder = mkdtempSync(path.join(tmpdir(), 'suite-contract-evidence-'));
    dirs.push(folder);
    await chooseFiles([folder], 'folder');
    const exported = await core.review.evidence.export({ sessionId: session.id, path: folder });
    expect(exported.files).toBe(2);
    expect(exported.folder.startsWith(folder)).toBe(true);
    await core.review.evidence.remove({ evidenceId: added.id });
    expect(await core.review.evidence.list({ sessionId: session.id })).toEqual([]);
  });

  test(
    'warns before testing your own pull request, naming the check and the base',
    async ({ core }) => {
      await signIn(core, 'token');
      const own = await core.review.preflight({ repository: shop, number: 134 });
      expect(own).toMatchObject({ mine: true, auth: 'token', branch: { name: 'release/1.x' } });
      expect(own.warnings).toContain('ownPullRequest');
      expect((await core.review.preflight({ repository: shop, number: 128 })).check).toBe('QA');
    },
    SLOW,
  );

  test(
    "answers whether a commit was signed off: #120's merge approved, a direct push in none",
    async ({ core }) => {
      const merge = 'e1e2e3f'.padEnd(40, '0');
      expect(await core.review.approvals.forCommit({ repository: shop, sha: merge })).toMatchObject({
        state: 'unknown',
        reason: 'notSignedIn',
      });
      await signIn(core);
      expect(await core.review.approvals.forCommit({ repository: shop, sha: merge })).toMatchObject({
        state: 'approved',
        pull: { number: 120, state: 'merged', mergeSha: merge },
        approvedBy: { login: 'ana' },
      });
      expect(
        (await core.review.approvals.forCommit({ repository: shop, sha: 'd0d1d2d'.padEnd(40, '0') })).state,
      ).toBe('none');
    },
    SLOW,
  );

  test(
    'lists pull requests to test across repositories, review requests included',
    async ({ core }) => {
      await signIn(core, 'token');
      const { items } = await core.review.pulls.toTest();
      expect(items).toContainEqual(expect.objectContaining({ number: 128, reason: 'requested' }));
    },
    SLOW,
  );

  // Review Phase 3 plan §6 (2.33.0): mock only until each core PR builds its part.
  test(
    "starts a session in a mode, keeping that mode's steps",
    async ({ core }) => {
      await signIn(core, 'token');
      const session = await core.review.sessions.start({
        repository: shop,
        number: 128,
        checklist: { kind: 'file', id: 'smoke' },
        mode: 'product',
        pullSteps: false,
      });
      expect(session.mode).toBe('product');
      for (const step of session.steps)
        expect(step.roles.includes('qa') && !step.roles.includes('product')).toBe(false);
    },
    SLOW,
  );

  test(
    'runs an exploratory session: the timer, notes, and a wrap-up posted exactly as previewed',
    async ({ core }) => {
      await signIn(core, 'token');
      const session = await core.review.sessions.start({
        repository: shop,
        number: 128,
        checklist: { kind: 'explore', charter: 'Explore refunds with partial payments', minutes: 30 },
      });
      expect(session).toMatchObject({
        explore: { minutes: 30, runningSince: null },
        steps: [{ id: 'charter' }],
      });
      expect(
        (await core.review.explore.timer({ sessionId: session.id, action: 'start' })).runningSince,
      ).not.toBeNull();
      const note = await core.review.notes.add({
        sessionId: session.id,
        kind: 'bug',
        text: 'Totals off by a cent',
      });
      expect(await core.review.notes.update({ noteId: note.id, kind: 'question' })).toMatchObject({
        kind: 'question',
      });
      expect(await core.review.notes.list({ sessionId: session.id })).toHaveLength(1);
      await expect(
        core.review.submit.preview({ sessionId: session.id, verdict: 'comment', summary: '' }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'exploratory' } });
      const preview = await core.review.explore.preview({ sessionId: session.id, summary: 'One question.' });
      await expect(
        core.review.explore.post({ sessionId: session.id, previewHash: 'f'.repeat(64) }),
      ).rejects.toMatchObject({ code: 'PREVIEW_REQUIRED' });
      expect(
        (await core.review.explore.post({ sessionId: session.id, previewHash: preview.previewHash })).comment
          .id,
      ).toBeTruthy();
      await core.review.notes.remove({ noteId: note.id });
      expect(await core.review.notes.list({ sessionId: session.id })).toEqual([]);
    },
    SLOW,
  );

  test(
    'opens a review window on the target, allows a host, captures a step and closes',
    async ({ core, openWindow }) => {
      await signIn(core, 'token');
      const session = await passedSession(core);
      await core.review.sessions.update({
        sessionId: session.id,
        patch: { target: { kind: 'url', url: 'http://pr-128.shop.localhost:8180/' } },
      });
      const window = await core.review.browser.open({ sessionId: session.id });
      expect(window).toMatchObject({ sessionId: session.id, loopback: ['pr-128.shop.localhost:8180'] });
      await expect(
        core.review.browser.navigate({ browserId: window.id, to: { url: 'https://cdn.example.dev/app.js' } }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'notCovered' } });
      const allowed = await core.review.browser.allow({
        browserId: window.id,
        host: 'cdn.example.dev',
        port: 443,
        remember: true,
      });
      expect(allowed.hosts).toContainEqual({ host: 'cdn.example.dev', port: 443 });
      expect(await core.review.browser.hosts({ repository: shop })).toContainEqual({
        host: 'cdn.example.dev',
        port: 443,
      });
      await core.review.browser.forget({ repository: shop, host: 'cdn.example.dev', port: 443 });
      await core.review.browser.navigate({ browserId: window.id, to: 'reload' });
      const { evidence, capture } = await core.review.browser.capture({
        browserId: window.id,
        stepId: 'refunds',
      });
      expect(capture).toMatchObject({ evidenceId: evidence.id, stepId: 'refunds' });
      expect((await core.review.captures.get({ captureId: capture.id })).id).toBe(capture.id);
      expect(await core.review.captures.list({ sessionId: session.id })).toHaveLength(1);
      await core.review.captures.remove({ captureId: capture.id });
      // 2.56.0: a mock-up blended by difference and hidden is still on; off turns it off.
      const overlay = {
        browserId: window.id,
        image:
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
        opacity: 0.5,
        offset: { x: 4, y: -10 },
        follow: true,
      };
      await core.review.browser.overlay(overlay);
      await core.review.browser.overlay({ ...overlay, blend: 'difference', visible: false });
      expect((await core.review.browser.list())[0]?.overlay).toBe(true);
      await expect(
        core.review.browser.overlay({ ...overlay, blend: 'multiply' as 'difference' }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
      await core.review.browser.overlay({ browserId: window.id, off: true });
      expect((await core.review.browser.list())[0]?.overlay).toBe(false);
      // Only the window that opened it drives it.
      await expect(openWindow('other').review.browser.close({ browserId: window.id })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
      expect((await core.review.browser.list()).map((b) => b.id)).toEqual([window.id]);
      await core.review.browser.close({ browserId: window.id });
      expect(await core.review.browser.list()).toEqual([]);
    },
    { ...SLOW, mockOnly: '14.15' },
  );

  test(
    'opens the branch site as a persona beside the base site, syncs the views and captures both (2.65.0)',
    async ({ core }) => {
      await signIn(core, 'token');
      const session = await passedSession(core);
      await core.review.sessions.update({
        sessionId: session.id,
        patch: { target: { kind: 'url', url: 'http://pr-128.shop.localhost:8180/' } },
      });
      expect(await core.review.browser.personas({ sessionId: session.id })).toEqual([]);
      await expect(
        core.review.browser.open({ sessionId: session.id, persona: 'admin' }),
      ).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        data: { reason: 'noPersona' },
      });
      await expect(
        core.review.browser.open({ sessionId: session.id, baseSiteId: 'base' }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'noBase' } });
      await core.review.sessions.update({
        sessionId: session.id,
        patch: { target: { kind: 'site', branch: 'pr-128', siteId: null } },
      });
      const personas = await core.review.browser.personas({ sessionId: session.id });
      expect(personas.length).toBeGreaterThan(0);
      for (const persona of personas)
        expect(Object.keys(persona).sort()).toEqual(
          Object.keys(persona)
            .filter((key) => ['id', 'label', 'detail'].includes(key))
            .sort(),
        );
      const plain = await core.review.browser.open({ sessionId: session.id });
      expect(plain.persona).toBeUndefined();
      const window = await core.review.browser.open({
        sessionId: session.id,
        persona: personas[0]!.id,
        baseSiteId: 'base',
      });
      expect(window.id).not.toBe(plain.id);
      expect(window).toMatchObject({
        persona: { id: personas[0]!.id, label: personas[0]!.label },
        base: { siteId: 'base' },
      });
      await core.review.browser.sync({ browserId: window.id, from: 'branch' });
      await expect(core.review.browser.sync({ browserId: plain.id, from: 'branch' })).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      });
      const taken = await core.review.browser.capture({ browserId: window.id, stepId: 'refunds' });
      expect(taken.capture.side).toBe('branch');
      expect(taken.base?.capture).toMatchObject({ side: 'base', evidenceId: taken.base?.evidence.id });
      await core.review.browser.close({ browserId: window.id });
      await core.review.browser.close({ browserId: plain.id });
    },
    { ...SLOW, mockOnly: '14.16' },
  );

  test(
    'shows what suggesting steps would send, then adds a suggestion as a suggested step (2.71.0)',
    async ({ core }) => {
      await signIn(core, 'token');
      const session = await passedSession(core);
      expect((await core.review.steps.suggest({ sessionId: session.id })).blocked).toBe('aiDisabled');
      await core.ai.setEnabled({ enabled: true });
      const provider = await core.ai.providers.save({
        provider: {
          kind: 'anthropic',
          name: 'Anthropic',
          baseUrl: 'https://api.anthropic.com',
          model: 'claude',
        },
      });
      await core.ai.providers.setKey({ id: provider.id, key: 'sk-ant-contract' });
      const preview = await core.review.steps.suggest({ sessionId: session.id });
      expect(preview).toMatchObject({ blocked: null, needsReview: true });
      expect(preview.parts.map((part) => part.kind)).toEqual(
        expect.arrayContaining(['pullRequest', 'files', 'steps']),
      );
      const updated = await core.review.sessions.update({
        sessionId: session.id,
        patch: { extraSteps: [{ title: 'Refund twice', detail: 'From two tabs.', suggested: true }] },
      });
      expect(updated.steps.at(-1)).toMatchObject({
        title: 'Refund twice',
        addedByTester: true,
        suggested: true,
      });
      await core.ai.setEnabled({ enabled: false });
    },
    { ...SLOW, mockOnly: '5.16' },
  );

  test(
    'files a finding from a captured step, previews it, and posts exactly what was previewed',
    async ({ core }) => {
      await signIn(core, 'token');
      const session = await passedSession(core);
      await core.review.sessions.update({
        sessionId: session.id,
        patch: { target: { kind: 'url', url: 'http://pr-128.shop.localhost:8180/' } },
      });
      const window = await core.review.browser.open({ sessionId: session.id });
      const { evidence, capture } = await core.review.browser.capture({
        browserId: window.id,
        stepId: 'refunds',
      });
      const finding = await core.review.findings.create({
        sessionId: session.id,
        stepId: 'refunds',
        title: 'Refunding two orders fails',
      });
      expect(finding).toMatchObject({ stepId: 'refunds', evidenceId: evidence.id, captureId: capture.id });
      expect((await core.review.findings.list({ sessionId: session.id })).map((f) => f.id)).toEqual([
        finding.id,
      ]);
      expect((await core.review.findings.get({ findingId: finding.id })).id).toBe(finding.id);
      const preview = await core.review.findings.preview({ findingId: finding.id, as: 'comment' });
      expect(preview).toMatchObject({ as: 'comment', title: null });
      await expect(
        core.review.findings.post({ findingId: finding.id, previewHash: 'f'.repeat(64) }),
      ).rejects.toMatchObject({ code: 'PREVIEW_REQUIRED' });
      const posted = await core.review.findings.post({
        findingId: finding.id,
        previewHash: preview.previewHash,
      });
      expect(posted.url).toMatch(/^https:\/\//);
      await core.review.findings.remove({ findingId: finding.id });
      await expect(core.review.findings.get({ findingId: finding.id })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
      await core.review.browser.close({ browserId: window.id });
    },
    // It needs the review window's capture, which the core's contract run doesn't have (review.browser.*).
    { ...SLOW, mockOnly: '14.15' },
  );

  test('files a finding without a capture, posts what was previewed, and tracks no URL target', async ({
    core,
  }) => {
    await signIn(core, 'token');
    const session = await passedSession(core);
    await core.review.sessions.update({
      sessionId: session.id,
      patch: { target: { kind: 'url', url: 'http://pr-128.shop.localhost:8180/' } },
    });
    const finding = await core.review.findings.create({
      sessionId: session.id,
      stepId: 'refunds',
      title: 'Refunding two orders fails',
    });
    expect(finding).toMatchObject({
      evidenceId: null,
      captureId: null,
      requests: [],
      diffState: 'noDatabase',
    });
    expect((await core.review.findings.list({ sessionId: session.id })).map((f) => f.id)).toEqual([
      finding.id,
    ]);
    expect(await core.review.findings.tracking({ sessionId: session.id })).toMatchObject({
      available: false,
      on: false,
      step: null,
    });
    await expect(core.review.findings.track({ sessionId: session.id, on: true })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'notTrackable' },
    });
    const preview = await core.review.findings.preview({ findingId: finding.id, as: 'comment' });
    expect(preview.body).toContain('Refunding two orders fails');
    const posted = await core.review.findings.post({
      findingId: finding.id,
      previewHash: preview.previewHash,
    });
    expect(posted).toMatchObject({ as: 'comment', url: expect.stringMatching(/^https:\/\//) as string });
    expect((await core.review.findings.get({ findingId: finding.id })).posted).toHaveLength(1);
    await core.review.findings.remove({ findingId: finding.id });
    await expect(core.review.findings.get({ findingId: finding.id })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  test("refuses findings' params out of bounds or with an id that isn't one", async ({ core }) => {
    const finding = '0192f3a4-7b2c-7d4e-8f90-1a2b3c4d5e6f';
    const refused = (call: Promise<unknown>) => expect(call).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await refused(core.review.findings.get({ findingId: '../x' }));
    await refused(core.review.findings.remove({ findingId: finding.toUpperCase() }));
    await refused(
      core.review.findings.create({ sessionId: 's1', stepId: 'refunds', title: 'x'.repeat(201) }),
    );
    await refused(core.review.findings.create({ sessionId: 's1', stepId: 'refunds', title: 'two\nlines' }));
    await refused(core.review.findings.create({ sessionId: 's1', stepId: '../refunds', title: 'x' }));
    await refused(
      core.review.findings.create({ sessionId: 's1', stepId: 'refunds', title: 'x', evidenceId: 'e1' }),
    );
    await refused(core.review.findings.preview({ findingId: finding, as: 'review' as never }));
    await refused(
      core.review.findings.post({ findingId: finding, previewHash: 'x', body: 'injected' } as never),
    );
    await refused(core.review.findings.track({ sessionId: 's1', on: 'yes' as never }));
  });

  test(
    'asks about every pull request merged since the live commit',
    async ({ core }) => {
      await signIn(core);
      const since = 'c0c0c0c'.padEnd(40, '0');
      const range = await core.review.approvals.forCommit({
        repository: shop,
        sha: 'e1e2e3f'.padEnd(40, '0'),
        since,
      });
      expect(range).toMatchObject({
        state: 'approved',
        range: { since, pulls: [{ number: 120, state: 'approved' }] },
      });
      expect(
        await core.review.approvals.forCommit({ repository: shop, sha: 'd0d1d2d'.padEnd(40, '0'), since }),
      ).toMatchObject({ state: 'pending', reason: 'unreviewedCommits' });
    },
    SLOW,
  );

  test(
    'signs off a GitLab merge request with a status and its external check',
    async ({ core }) => {
      await core.accounts.addToken({ kind: 'gitlab', token: 'glpat-contract' });
      const storefront = { host: 'gitlab.com', owner: 'acme/web', name: 'storefront' };
      const session = await core.review.sessions.start({
        repository: storefront,
        number: 12,
        checklist: { kind: 'builtIn' },
      });
      for (const step of session.steps)
        await core.review.sessions.setStep({ sessionId: session.id, stepId: step.id, result: 'pass' });
      const preview = await core.review.submit.preview({
        sessionId: session.id,
        verdict: 'approve',
        summary: '',
      });
      expect(preview).toMatchObject({
        record: { kind: 'status', context: 'QA', state: 'success' },
        externalCheck: { name: 'QA', status: 'passed' },
        unapprove: false,
      });
      const posted = await core.review.submit.post({
        sessionId: session.id,
        previewHash: preview.previewHash,
      });
      expect(posted).toMatchObject({
        state: 'posted',
        external: expect.objectContaining({ id: expect.any(String) as string }) as object,
      });
    },
    SLOW,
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
