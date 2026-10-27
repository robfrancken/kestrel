import { BUILT_IN_CHECKLIST, PULL_TITLE_MAX } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { osLabel } from '../service';
import { ana, harness, projectData, sessionEvents, sha, shop } from './fakes';

// Review design §3.3 and §2 item 7 of the plan: a session pins the pull request's head as the tested commit and
// snapshots its checklist; a pull request has one current session (open, or submitted) until Start over supersedes it.

const start = (h: ReturnType<typeof harness>, extra: Record<string, unknown> = {}) =>
  h.service.sessions.start(
    { repository: shop, number: 128, checklist: { kind: 'file', id: 'smoke' }, ...extra },
    h.signal,
  );

describe('review.sessions.start', () => {
  it('answers UNSUPPORTED for a product or design mode, and for an exploratory session, until WP 14.17', async () => {
    const h = harness();
    for (const mode of ['product', 'design'] as const)
      await expect(
        h.service.sessions.start(
          { repository: shop, number: 128, checklist: { kind: 'builtIn' }, mode },
          h.signal,
        ),
      ).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    await expect(
      h.service.sessions.start(
        { repository: shop, number: 128, checklist: { kind: 'explore', charter: 'Refunds', minutes: 30 } },
        h.signal,
      ),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED' });
  });

  it("pins the head as the tested commit and snapshots the base branch's checklist", async () => {
    const h = harness();
    const session = await start(h);
    expect(session).toMatchObject({
      repository: shop,
      number: 128,
      title: 'Pull request 128',
      author: 'bob',
      mine: false,
      baseRef: 'main',
      testedSha: sha('a'),
      headSha: sha('a'),
      checklist: { kind: 'file', id: 'smoke', name: 'Smoke test', check: 'QA', source: { ref: 'main' } },
      target: { kind: 'none' },
      environment: { os: 'macOS 26', browser: null },
      state: 'open',
      submissions: [],
    });
    expect(session.steps).toEqual([
      {
        id: 'sign-in-as-the-seeded-admin',
        title: 'Sign in as the seeded admin',
        detail: null,
        paths: [],
        addedByTester: false,
        fromPullRequest: false,
        retest: false,
        previous: null,
        evidence: 0,
        roles: [],
        captures: 0,
        result: null,
        note: '',
      },
      expect.objectContaining({ id: 'refunds', addedByTester: false }),
    ]);
    expect(sessionEvents(h)).toEqual([{ sessionId: session.id, reason: 'created' }]);

    // Later edits to the file don't change a session in progress.
    h.github.files.delete('main');
    expect((await h.service.sessions.get(session.id, h.signal)).steps).toHaveLength(2);
  });

  it("caps the pull request's title, when the session starts and when it is refreshed", async () => {
    const h = harness();
    h.github.pullRequests[0]!.title = 't'.repeat(PULL_TITLE_MAX + 5);
    const session = await start(h);
    expect(session.title).toHaveLength(PULL_TITLE_MAX);
    h.github.pullRequests[0]!.title = 'u'.repeat(PULL_TITLE_MAX + 5);
    expect((await h.service.sessions.get(session.id, h.signal)).title).toBe('u'.repeat(PULL_TITLE_MAX));
  });

  it('marks the pull request as mine when the signed-in login opened it', async () => {
    const h = harness();
    const session = await h.service.sessions.start(
      { repository: shop, number: 134, checklist: { kind: 'builtIn' } },
      h.signal,
    );
    expect(session.mine).toBe(true);
    expect(session.steps.map((s) => s.id)).toEqual(BUILT_IN_CHECKLIST.steps.map((s) => s.id));
    expect(session.checklist).toEqual({
      kind: 'builtIn',
      id: null,
      name: 'Smoke test',
      check: 'QA',
      source: null,
    });
  });

  it("labels an ad-hoc checklist's steps as the tester's, and posts under the base file's check", async () => {
    const h = harness();
    h.github.files.set(
      'main',
      JSON.stringify({
        version: 1,
        environments: [{ key: 'local', name: 'L', tag: 'local' }],
        review: { check: 'UAT' },
      }),
    );
    const session = await h.service.sessions.start(
      {
        repository: shop,
        number: 128,
        checklist: { kind: 'adhoc', name: 'Quick look', steps: ['Opens', 'Opens'] },
      },
      h.signal,
    );
    expect(session.checklist).toMatchObject({
      kind: 'adhoc',
      name: 'Quick look',
      check: 'UAT',
      source: null,
    });
    expect(session.steps.map((s) => [s.id, s.addedByTester])).toEqual([
      ['opens', true],
      ['opens-2', true],
    ]);
  });

  it('refuses an unknown file checklist, an unknown Project, and a missing account', async () => {
    const h = harness();
    await expect(start(h, { checklist: { kind: 'file', id: 'nope' } })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(start(h, { projectId: 'nope' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    h.accounts.accounts.length = 0;
    await expect(start(h)).rejects.toMatchObject({ code: 'ACCOUNT_REQUIRED', data: { host: 'github.com' } });
  });

  it('returns the current session, and starts over at the current head on request', async () => {
    const h = harness();
    const first = await start(h);
    expect((await start(h, { checklist: { kind: 'builtIn' } })).id).toBe(first.id);

    h.github.pullRequests[0]!.headSha = sha('b');
    const again = await start(h, { checklist: { kind: 'builtIn' }, restart: true });
    expect(again.id).not.toBe(first.id);
    expect(again).toMatchObject({ testedSha: sha('b'), checklist: { kind: 'builtIn' }, state: 'open' });
    expect((await h.service.sessions.get(first.id, h.signal)).state).toBe('superseded');
    expect(sessionEvents(h).slice(1)).toEqual([
      { sessionId: first.id, reason: 'superseded' },
      { sessionId: again.id, reason: 'created' },
    ]);
    expect(h.service.sessions.list({ repository: shop, state: 'open' }).map((s) => s.id)).toEqual([again.id]);

    for (const change of [
      () => h.service.sessions.setStep({ sessionId: first.id, stepId: 'refunds', result: 'pass' }),
      () => h.service.sessions.update(first.id, { target: { kind: 'none' } }),
    ])
      expect(change).toThrow(
        expect.objectContaining({ code: 'INVALID_INPUT', data: { reason: 'superseded' } }),
      );
  });

  it('keeps one current session when two starts race', async () => {
    const h = harness();
    const [a, b] = await Promise.all([start(h), start(h)]);
    expect(a.id).toBe(b.id);
    expect(h.service.sessions.list({ repository: shop })).toHaveLength(1);
  });

  it('records the Project and its environment', async () => {
    const h = harness();
    const project = h.store.projects.insert({
      rootPath: '/work/shop',
      data: projectData(),
    });
    expect(await start(h, { projectId: project.id, environmentKey: 'local' })).toMatchObject({
      projectId: project.id,
      environmentKey: 'local',
    });
  });
});

describe('review.sessions.update and setStep', () => {
  it('records a result and a note, and keeps the note when only the result changes', async () => {
    const h = harness();
    const session = await start(h);
    h.service.sessions.setStep({
      sessionId: session.id,
      stepId: 'refunds',
      result: 'fail',
      note: 'Stays paid',
    });
    h.service.sessions.setStep({ sessionId: session.id, stepId: 'refunds', result: 'blocked' });
    const read = await h.service.sessions.get(session.id, h.signal);
    expect(read.steps[1]).toMatchObject({ result: 'blocked', note: 'Stays paid' });
    expect(() =>
      h.service.sessions.setStep({ sessionId: session.id, stepId: 'nope', result: 'pass' }),
    ).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
    expect(sessionEvents(h).at(-1)).toEqual({ sessionId: session.id, reason: 'updated' });
  });

  it("sets the target and browser, and keeps the tester's steps' results across edits", async () => {
    const h = harness();
    const session = await start(h);
    const updated = h.service.sessions.update(session.id, {
      target: { kind: 'url', url: 'https://staging.acme.test/orders' },
      environment: { browser: 'Firefox' },
      extraSteps: ['Totals update', 'Refund email'],
    });
    expect(updated.target).toEqual({ kind: 'url', url: 'https://staging.acme.test/orders' });
    expect(updated.environment).toEqual({ os: 'macOS 26', browser: 'Firefox' });
    expect(updated.steps.slice(2).map((s) => [s.id, s.addedByTester])).toEqual([
      ['added-totals-update', true],
      ['added-refund-email', true],
    ]);
    h.service.sessions.setStep({ sessionId: session.id, stepId: 'added-refund-email', result: 'pass' });
    h.service.sessions.setStep({ sessionId: session.id, stepId: 'added-totals-update', result: 'fail' });

    // Dropping a step drops its result; the others keep theirs, and the checklist's steps stay first.
    const edited = h.service.sessions.update(session.id, {
      extraSteps: ['Refund email', 'Totals update again'],
    });
    expect(edited.steps.map((s) => [s.id, s.result])).toEqual([
      ['sign-in-as-the-seeded-admin', null],
      ['refunds', null],
      ['added-refund-email', 'pass'],
      ['added-totals-update-again', null],
    ]);
    const restored = h.service.sessions.update(session.id, { extraSteps: ['Totals update'] });
    expect(restored.steps.at(-1)).toMatchObject({ id: 'added-totals-update', result: null });
  });
});

describe('review.sessions.get, list and remove', () => {
  it('refreshes the head from the pull request, and keeps the last one seen when GitHub is unreachable', async () => {
    const h = harness();
    const session = await start(h);
    h.github.pullRequests[0]!.headSha = sha('c');
    expect(await h.service.sessions.get(session.id, h.signal)).toMatchObject({
      testedSha: sha('a'),
      headSha: sha('c'),
    });
    h.github.pullRequests[0]!.headSha = sha('d');
    h.github.failNext('pull', { code: 'CONNECTION_REFUSED', message: 'Offline', retryable: true });
    expect((await h.service.sessions.get(session.id, h.signal)).headSha).toBe(sha('c'));
    expect(h.service.sessions.list({})[0]).toMatchObject({ id: session.id, headSha: sha('c') });
  });

  it('lists summaries newest first with their counts', async () => {
    const h = harness();
    const first = await start(h);
    h.clock.now = new Date('2026-10-21T11:00:00.000Z');
    const second = await h.service.sessions.start(
      { repository: shop, number: 131, checklist: { kind: 'builtIn' } },
      h.signal,
    );
    h.clock.now = new Date('2026-10-21T12:00:00.000Z');
    h.service.sessions.setStep({ sessionId: first.id, stepId: 'refunds', result: 'na' });
    expect(h.service.sessions.list({})).toEqual([
      expect.objectContaining({
        id: first.id,
        verdict: null,
        counts: { total: 2, pass: 0, fail: 0, blocked: 0, na: 1 },
        updatedAt: '2026-10-21T12:00:00.000Z',
      }),
      expect.objectContaining({ id: second.id, number: 131 }),
    ]);
  });

  it('removes a session', async () => {
    const h = harness();
    const session = await start(h);
    h.service.sessions.remove(session.id);
    await expect(h.service.sessions.get(session.id, h.signal)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(() => h.service.sessions.remove(session.id)).toThrow(
      expect.objectContaining({ code: 'NOT_FOUND' }),
    );
    expect(sessionEvents(h).at(-1)).toEqual({ sessionId: session.id, reason: 'removed' });
  });

  it('needs no account to read a session', async () => {
    const h = harness();
    const session = await start(h);
    h.accounts.accounts.length = 0;
    expect((await h.service.sessions.get(session.id, h.signal)).id).toBe(session.id);
    expect(h.accounts.forHost('github', ana.host)).toBeNull();
  });
});

describe('osLabel', () => {
  it.each([
    ['darwin', '25.6.0', 'macOS 26'],
    ['darwin', '24.1.0', 'macOS 15'],
    ['darwin', '20.0.0', 'macOS 11'],
    ['darwin', '19.6.0', 'macOS 10.15'],
    ['win32', '10.0.22631', 'Windows 11'],
    ['win32', '10.0.19045', 'Windows 10'],
    ['linux', '6.8.0-45-generic', 'Linux 6.8'],
  ] as const)('names %s %s as %s', (platform, release, label) => {
    expect(osLabel(platform, release)).toBe(label);
  });
});
